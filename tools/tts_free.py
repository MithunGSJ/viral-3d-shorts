"""Free neural TTS + word-level timing generator using edge-tts.

Reads `script.json` (`{"lines": [{"id": "...", "vo": "...", optional "speaker"/"voice"/"pitch"/"rate"}]}`)
in the current working directory and produces `voice_raw.mp3` + `timing_raw.json` matching the
exact schema expected by `tools/fit.py` and `tools/captions.py`.

Supports:
- Real ffmpeg `silenceremove` dead-air trimming per line with leading-offset timing adjustment.
- Optional per-line multi-voice acting (`speaker`: `narrator` | `hero` | `doubter`, or explicit
  `voice` / `pitch` / `rate`), with safe retry fallbacks and 100% v1 backward compatibility.

Usage (inside an episode directory):
    python3 ../../tools/tts_free.py [--voice en-US-AndrewMultilingualNeural] [--rate +8%] [--multi-voice]
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import subprocess
import tempfile
import wave
from pathlib import Path

import edge_tts

DEFAULT_VOICE = os.environ.get("FREE_TTS_VOICE", "en-US-ChristopherNeural")
DEFAULT_RATE = os.environ.get("FREE_TTS_RATE", "+0%")
BACKUP_VOICES = ["en-US-GuyNeural", "en-US-BrianNeural", "en-US-EricNeural"]
SPEAKER_PRESETS: dict[str, dict[str, str]] = {
    "narrator": {"voice": "en-US-ChristopherNeural", "pitch": "-2Hz", "rate": "-2%"},
    "doubter": {"voice": "en-US-BrianNeural", "pitch": "-4Hz", "rate": "+0%"},
    "hero": {"voice": "en-US-GuyNeural", "pitch": "+0Hz", "rate": "-4%"},
}
# Trim ONLY outer leading/trailing dead air — NEVER shred natural internal comma/ellipsis pauses!
SILENCE_REMOVE_FILTER = (
    "silenceremove=start_periods=1:start_threshold=-42dB:start_duration=0.05,"
    "areverse,silenceremove=start_periods=1:start_threshold=-42dB:start_duration=0.08,areverse"
)
LEAD_SECONDS = 0.16
LINE_GAP_SECONDS = 0.24
TAIL_SECONDS = 0.45

RATE_RE = re.compile(r"^[+-]\d+%$")
PITCH_RE = re.compile(r"^[+-]\d+Hz$")


def probe_duration(audio_path: str) -> float:
    """Return duration in seconds using ffprobe."""
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            audio_path,
        ],
        text=True,
    ).strip()
    return float(out)


def _measure_leading_silence_sec(wav_path: str, threshold_db: float = -42.0) -> float:
    """Measure leading silence duration of a mono 16-bit PCM WAV using stdlib wave."""
    import array
    import math

    try:
        with wave.open(wav_path, "rb") as wf:
            if wf.getsampwidth() != 2 or wf.getnchannels() != 1:
                return 0.0
            sr = wf.getframerate()
            thresh = int(32767.0 * (10.0 ** (threshold_db / 20.0)))
            chunk_frames = 2048
            seen = 0
            while True:
                raw = wf.readframes(chunk_frames)
                if not raw:
                    return 0.0
                samples = array.array("h")
                samples.frombytes(raw)
                for idx, val in enumerate(samples):
                    if abs(val) >= thresh:
                        return (seen + idx) / float(sr)
                seen += len(samples)
    except Exception:
        return 0.0
    return 0.0


def normalize_rate(rate: str | None, fallback: str) -> str:
    val = (rate or "").strip()
    return val if RATE_RE.match(val) else fallback


def normalize_pitch(pitch: str | None, fallback: str = "+0Hz") -> str:
    val = (pitch or "").strip()
    return val if PITCH_RE.match(val) else fallback


def resolve_line_voice(
    line: dict, default_voice: str, default_rate: str, multi_voice: bool
) -> tuple[str, str, str, str]:
    """Return (speaker, voice, rate, pitch) for a script line."""
    speaker = str(line.get("speaker") or "narrator").strip().lower()
    if speaker not in SPEAKER_PRESETS:
        speaker = "narrator"

    explicit_voice = str(line.get("voice") or "").strip()
    explicit_rate = str(line.get("rate") or "").strip()
    explicit_pitch = str(line.get("pitch") or "").strip()

    if explicit_voice or explicit_rate or explicit_pitch or (multi_voice and speaker != "narrator"):
        preset = SPEAKER_PRESETS[speaker]
        voice = explicit_voice or (preset["voice"] if multi_voice else default_voice)
        rate = normalize_rate(explicit_rate or (preset["rate"] if multi_voice else default_rate), default_rate)
        pitch = normalize_pitch(explicit_pitch or preset["pitch"], "+0Hz")
        return speaker, voice, rate, pitch

    return speaker, default_voice, normalize_rate(default_rate, "+0%"), "+0Hz"


def align_words_to_boundaries(
    text: str, boundaries: list[tuple[str, float]], line_dur: float
) -> list[dict]:
    """Map script tokens to edge-tts WordBoundary timestamps cleanly."""
    tokens = [t for t in text.split() if t]
    if not tokens:
        return []
    if not boundaries:
        step = line_dur / len(tokens)
        return [{"w": tok, "t": round(i * step, 3)} for i, tok in enumerate(tokens)]

    norm = lambda s: re.sub(r"[^a-z0-9]", "", s.lower())
    words: list[dict] = []
    bi = 0
    for i, tok in enumerate(tokens):
        nt = norm(tok)
        matched_t = None
        for probe in range(bi, min(len(boundaries), bi + 4)):
            bw, bt = boundaries[probe]
            nb = norm(bw)
            if nb and nt and (nb == nt or nt.startswith(nb) or nb.startswith(nt)):
                matched_t = bt
                bi = probe + 1
                break
        if matched_t is None:
            if bi < len(boundaries):
                matched_t = boundaries[bi][1]
                bi += 1
            else:
                prev_t = words[-1]["t"] if words else 0.0
                rem = max(0.05, line_dur - prev_t)
                matched_t = prev_t + rem / max(1, len(tokens) - i)
        words.append({"w": tok, "t": round(max(0.0, matched_t), 3)})
    return words


def remap_words_after_trim(
    words: list[dict], raw_dur: float, trimmed_dur: float, lead_trim: float
) -> list[dict]:
    """Shift and gently rescale word timestamps after ffmpeg silenceremove trimming."""
    if not words or trimmed_dur <= 0.0:
        return words
    eff_raw = max(trimmed_dur, raw_dur - lead_trim)
    scale = trimmed_dur / eff_raw if eff_raw > trimmed_dur + 0.04 else 1.0
    out: list[dict] = []
    prev = 0.0
    for w in words:
        t = (float(w["t"]) - lead_trim) * scale
        t = max(prev, min(max(0.0, trimmed_dur - 0.02), t))
        out.append({"w": w["w"], "t": round(t, 3)})
        prev = t
    return out


async def synth_line(
    text: str,
    out_mp3: str,
    voice: str,
    rate: str,
    pitch: str = "+0Hz",
    retries: int = 5,
) -> list[tuple[str, float]]:
    """Synthesize a single line and collect (word, offset_seconds) boundaries with retries."""
    last_exc: Exception | None = None
    safe_rate = normalize_rate(rate, "+0%")
    safe_pitch = normalize_pitch(pitch, "+0Hz")
    candidates = [voice, voice] + [v for v in BACKUP_VOICES if v != voice]
    for attempt in range(1, retries + 1):
        try_voice = candidates[min(attempt - 1, len(candidates) - 1)]
        try_pitch = safe_pitch if attempt <= 2 else "+0Hz"
        try:
            async def _fetch() -> list[tuple[str, float]]:
                kwargs: dict[str, str] = {"voice": try_voice, "rate": safe_rate, "boundary": "WordBoundary"}
                if try_pitch != "+0Hz":
                    kwargs["pitch"] = try_pitch
                comm = edge_tts.Communicate(text, **kwargs)
                bounds: list[tuple[str, float]] = []
                with open(out_mp3, "wb") as f:
                    async for chunk in comm.stream():
                        ctype = chunk.get("type")
                        if ctype == "audio":
                            f.write(chunk["data"])
                        elif ctype == "WordBoundary":
                            bounds.append((chunk["text"], chunk["offset"] / 1e7))
                return bounds

            boundaries = await asyncio.wait_for(_fetch(), timeout=25.0)
            if not Path(out_mp3).exists() or Path(out_mp3).stat().st_size == 0:
                raise RuntimeError("edge-tts returned empty audio stream")
            return boundaries
        except Exception as exc:
            last_exc = exc
            if attempt < retries:
                print(
                    f"[tts_free] retry {attempt}/{retries} (voice={try_voice}, pitch={try_pitch}) after error: {exc}",
                    flush=True,
                )
                await asyncio.sleep(1.2 * attempt)
    raise RuntimeError(f"edge-tts failed after {retries} attempts on line {text!r}: {last_exc}") from last_exc


async def build_voice(
    script_path: Path, voice: str, rate: str, multi_voice: bool = False
) -> None:
    """Synthesize all script lines, trim silence, stitch voice_raw.mp3, and write timing_raw.json."""
    data = json.loads(script_path.read_text(encoding="utf-8"))
    raw_lines = data["lines"]

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        concat_inputs: list[str] = []
        filter_parts: list[str] = []

        lead_wav = str(tmp_dir / "lead.wav")
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"anullsrc=r=44100:cl=mono:d={LEAD_SECONDS}", lead_wav],
            check=True,
        )
        concat_inputs.extend(["-i", lead_wav])
        filter_parts.append("[0:a]")

        gap_wav = str(tmp_dir / "gap.wav")
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"anullsrc=r=44100:cl=mono:d={LINE_GAP_SECONDS}", gap_wav],
            check=True,
        )

        tail_wav = str(tmp_dir / "tail.wav")
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"anullsrc=r=44100:cl=mono:d={TAIL_SECONDS}", tail_wav],
            check=True,
        )

        cursor = LEAD_SECONDS
        timed_lines: list[dict] = []
        in_idx = 1

        for idx, line in enumerate(raw_lines):
            if idx > 0:
                await asyncio.sleep(0.35)
            speaker, line_voice, line_rate, line_pitch = resolve_line_voice(
                line, voice, rate, multi_voice=multi_voice
            )
            mp3_path = str(tmp_dir / f"line_{idx:03d}.mp3")
            raw_wav_path = str(tmp_dir / f"line_{idx:03d}_raw.wav")
            wav_path = str(tmp_dir / f"line_{idx:03d}.wav")
            boundaries = await synth_line(
                line["vo"], mp3_path, line_voice, line_rate, pitch=line_pitch
            )
            subprocess.run(
                ["ffmpeg", "-v", "error", "-y", "-i", mp3_path, "-ar", "44100", "-ac", "1", raw_wav_path],
                check=True,
            )
            raw_dur = probe_duration(raw_wav_path)
            lead_trim = _measure_leading_silence_sec(raw_wav_path, threshold_db=-42.0)
            subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-y", "-i", raw_wav_path,
                    "-af", SILENCE_REMOVE_FILTER,
                    "-ar", "44100", "-ac", "1", wav_path,
                ],
                check=True,
            )
            dur = probe_duration(wav_path)
            if dur < 0.08 and raw_dur >= 0.08:
                # Safety guard: if silenceremove ever over-trimmed a very quiet line, keep raw wav.
                wav_path = raw_wav_path
                dur = raw_dur
                lead_trim = 0.0
            words = align_words_to_boundaries(line["vo"], boundaries, raw_dur)
            words = remap_words_after_trim(words, raw_dur, dur, lead_trim)
            shifted_words = [
                {"w": w["w"], "t": round(cursor + w["t"], 3)} for w in words
            ]
            timed_lines.append(
                {
                    "id": line["id"],
                    "speaker": speaker,
                    "voice": line_voice,
                    "text": line["vo"],
                    "start": round(cursor, 3),
                    "end": round(cursor + dur, 3),
                    "words": shifted_words,
                }
            )
            concat_inputs.extend(["-i", wav_path])
            filter_parts.append(f"[{in_idx}:a]")
            in_idx += 1
            cursor += dur

            if idx < len(raw_lines) - 1:
                concat_inputs.extend(["-i", gap_wav])
                filter_parts.append(f"[{in_idx}:a]")
                in_idx += 1
                cursor += LINE_GAP_SECONDS

        concat_inputs.extend(["-i", tail_wav])
        filter_parts.append(f"[{in_idx}:a]")
        in_idx += 1

        fc = "".join(filter_parts) + f"concat=n={in_idx}:v=0:a=1[out]"
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y",
                *concat_inputs,
                "-filter_complex", fc,
                "-map", "[out]",
                "-codec:a", "libmp3lame",
                "-b:a", "128k",
                "voice_raw.mp3",
            ],
            check=True,
        )

    total_dur = round(cursor + TAIL_SECONDS, 3)
    Path("timing_raw.json").write_text(
        json.dumps({"duration": total_dur, "lines": timed_lines}, indent=1),
        encoding="utf-8",
    )
    for l in timed_lines:
        print(f"{l['id']} ({l['speaker']}/{l['voice']}): {l['start']:.2f}-{l['end']:.2f} {l['text']}")
    print(f"raw duration {total_dur}s (default_voice={voice}, rate={rate}, multi_voice={multi_voice})")


def main() -> None:
    ap = argparse.ArgumentParser(description="Free edge-tts voice + word timings")
    ap.add_argument("--script", default="script.json")
    ap.add_argument("--voice", default=DEFAULT_VOICE)
    ap.add_argument("--rate", default=DEFAULT_RATE)
    ap.add_argument("--multi-voice", action="store_true", help="Assign distinct voices/pitch to speaker=hero/doubter lines")
    args = ap.parse_args()
    asyncio.run(build_voice(Path(args.script), args.voice, args.rate, multi_voice=args.multi_voice))


if __name__ == "__main__":
    main()
