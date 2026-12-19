"""Free neural TTS + word-level timing generator using edge-tts.

Reads `script.json` (`{"lines": [{"id": "...", "vo": "..."}]}`) in the current
working directory and produces `voice_raw.mp3` + `timing_raw.json` matching the
exact schema expected by `tools/fit.py` and `tools/captions.py`.

Usage (inside an episode directory):
    python3 ../../tools/tts_free.py [--voice en-US-AndrewMultilingualNeural] [--rate +8%]
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

import edge_tts

DEFAULT_VOICE = os.environ.get("FREE_TTS_VOICE", "en-US-AndrewMultilingualNeural")
DEFAULT_RATE = os.environ.get("FREE_TTS_RATE", "+6%")
BACKUP_VOICES = ["en-US-BrianNeural", "en-US-GuyNeural", "en-US-ChristopherNeural"]
LEAD_SECONDS = 0.30
LINE_GAP_SECONDS = 0.14
TAIL_SECONDS = 0.60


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


async def synth_line(
    text: str, out_mp3: str, voice: str, rate: str, retries: int = 5
) -> list[tuple[str, float]]:
    """Synthesize a single line and collect (word, offset_seconds) boundaries with retries."""
    last_exc: Exception | None = None
    candidates = [voice, voice] + [v for v in BACKUP_VOICES if v != voice]
    for attempt in range(1, retries + 1):
        try_voice = candidates[min(attempt - 1, len(candidates) - 1)]
        try:
            async def _fetch() -> list[tuple[str, float]]:
                comm = edge_tts.Communicate(text, voice=try_voice, rate=rate, boundary="WordBoundary")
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
                print(f"[tts_free] retry {attempt}/{retries} (voice={try_voice}) after error: {exc}", flush=True)
                await asyncio.sleep(1.2 * attempt)
    raise RuntimeError(f"edge-tts failed after {retries} attempts on line {text!r}: {last_exc}") from last_exc


async def build_voice(script_path: Path, voice: str, rate: str) -> None:
    """Synthesize all script lines, stitch into voice_raw.mp3, and write timing_raw.json."""
    data = json.loads(script_path.read_text(encoding="utf-8"))
    raw_lines = data["lines"]

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        concat_inputs: list[str] = []
        filter_parts: list[str] = []

        # Leading silence
        lead_wav = str(tmp_dir / "lead.wav")
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                f"anullsrc=r=44100:cl=mono:d={LEAD_SECONDS}",
                lead_wav,
            ],
            check=True,
        )
        concat_inputs.extend(["-i", lead_wav])
        filter_parts.append("[0:a]")

        gap_wav = str(tmp_dir / "gap.wav")
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                f"anullsrc=r=44100:cl=mono:d={LINE_GAP_SECONDS}",
                gap_wav,
            ],
            check=True,
        )

        tail_wav = str(tmp_dir / "tail.wav")
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                f"anullsrc=r=44100:cl=mono:d={TAIL_SECONDS}",
                tail_wav,
            ],
            check=True,
        )

        cursor = LEAD_SECONDS
        timed_lines: list[dict] = []
        in_idx = 1

        for idx, line in enumerate(raw_lines):
            if idx > 0:
                await asyncio.sleep(0.35)
            mp3_path = str(tmp_dir / f"line_{idx:03d}.mp3")
            wav_path = str(tmp_dir / f"line_{idx:03d}.wav")
            boundaries = await synth_line(line["vo"], mp3_path, voice, rate)
            # Trim leading/trailing digital silence gently while preserving speech
            subprocess.run(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-y",
                    "-i",
                    mp3_path,
                    "-ar",
                    "44100",
                    "-ac",
                    "1",
                    wav_path,
                ],
                check=True,
            )
            dur = probe_duration(wav_path)
            words = align_words_to_boundaries(line["vo"], boundaries, dur)
            shifted_words = [
                {"w": w["w"], "t": round(cursor + w["t"], 3)} for w in words
            ]
            timed_lines.append(
                {
                    "id": line["id"],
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
                "ffmpeg",
                "-v",
                "error",
                "-y",
                *concat_inputs,
                "-filter_complex",
                fc,
                "-map",
                "[out]",
                "-codec:a",
                "libmp3lame",
                "-b:a",
                "128k",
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
        print(f"{l['id']}: {l['start']:.2f}-{l['end']:.2f} {l['text']}")
    print(f"raw duration {total_dur}s (voice={voice}, rate={rate})")


def main() -> None:
    ap = argparse.ArgumentParser(description="Free edge-tts voice + word timings")
    ap.add_argument("--script", default="script.json")
    ap.add_argument("--voice", default=DEFAULT_VOICE)
    ap.add_argument("--rate", default=DEFAULT_RATE)
    args = ap.parse_args()
    asyncio.run(build_voice(Path(args.script), args.voice, args.rate))


if __name__ == "__main__":
    main()
