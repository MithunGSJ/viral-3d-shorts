"""Expressive single-take storytelling narrator via Gemini 3.8 Flash TTS + word alignment.

Uses the `v1beta` Interactions API (`speech_metadata` annotations) so style instructions
are NEVER spoken aloud, and synthesizes the entire Short in ONE cohesive performance with
beat-by-beat emotional direction (hook -> escalation -> hush/reveal -> analogy -> ironic payoff).

Extracts word-level timestamps cleanly using `faster-whisper` (`base.en`, CPU int8, numpy input
loaded via stdlib `wave` + `scipy.signal.resample_poly` — zero PyAV or CUDA libcublas12 quirks!).

Reads `script.json` in CWD and writes `voice_raw.wav` (24k/44.1k mono 16-bit PCM) +
`voice_raw.mp3` + `timing_raw.json` matching `tools/fit.py` and `engine/story.js`.

Usage (inside an episode directory):
    python3 ../../tools/tts_gemini.py [--voice Algenib] [--single-narrator]
"""

from __future__ import annotations

import argparse
import base64
import difflib
import io
import json
import os
import re
import subprocess
import sys
import time
import wave
from math import gcd
from pathlib import Path

TTS_MODEL = os.environ.get("GEMINI_TTS_MODEL", "gemini-3.8-flash-tts")
DEFAULT_TTS_VOICE = os.environ.get("GEMINI_TTS_VOICE", "Algenib")
FALLBACK_TTS_VOICES = ("Algenib", "Charon", "Schedar")
DIALOGUE_VOICE_MAP = {
    "narrator": "Algenib",
    "doubter": "Puck",
    "hero": "Orus",
}

# Beat-by-beat acting directions (one cohesive storyteller arc, ~168-178 WPM engaged pace)
LINE_STYLE_BY_ID: dict[str, str] = {
    "hook": (
        "gripping deadpan documentary storyteller, intriguing hook, crisp engaged pace around "
        "172 words per minute, warm resonant chest voice, clear natural diction"
    ),
    "set": (
        "vivid calm narrator setting a scene, engaged steady pace around 172 words per minute, "
        "subtle storytelling warmth, clean brisk pacing"
    ),
    "esc1": (
        "engaged storyteller raising the stakes, brisk steady pace around 175 words per minute, "
        "slight anticipation on key details"
    ),
    "mock": (
        "wry slightly amused mocking delivery as if quoting a cocky skeptic, brisk natural rhythm "
        "around 172 words per minute, crisp attitude without shouting"
    ),
    "reply": (
        "calm, dry, deadpan quiet confidence, slightly slower steady delivery around 165 words per minute"
    ),
    "esc2": (
        "building quiet suspense and tension, brisk steady storytelling pace around 175 words per minute, "
        "grounded documentary authority"
    ),
    "wait": (
        "intrigued hush leaning in before a twist, slightly slower deliberate curiosity around "
        "158 words per minute, crisp pause right after the first word"
    ),
    "pivot": (
        "clear fascinated explainer revealing the real secret, warm authoritative resonance, "
        "engaged pace around 170 words per minute, bright clarity on key mechanism words"
    ),
    "analogy": (
        "warm conversational storyteller giving an everyday example, smooth clear pacing around "
        "170 words per minute, inviting and easy to picture"
    ),
    "end": (
        "dry amused ironic payoff landing the final twist cleanly, confident calm pace around "
        "165 words per minute, crisp final word"
    ),
}

DEFAULT_SINGLE_STYLE = (
    "calm gripping documentary storyteller, engaged pace around 170 words per minute, "
    "warm resonant voice, dry curiosity, natural micro-pauses at punctuation"
)

NUM_WORDS = {
    "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four", "5": "five",
    "6": "six", "7": "seven", "8": "eight", "9": "nine", "10": "ten", "11": "eleven",
    "12": "twelve", "13": "thirteen", "14": "fourteen", "15": "fifteen", "16": "sixteen",
    "17": "seventeen", "18": "eighteen", "19": "nineteen", "20": "twenty", "30": "thirty",
    "40": "forty", "50": "fifty", "60": "sixty", "70": "seventy", "80": "eighty", "90": "ninety",
    "100": "hundred", "1000": "thousand",
}
REV_NUM_WORDS = {v: k for k, v in NUM_WORDS.items()}


def _load_api_key(cli_key: str = "") -> str:
    key = (cli_key or os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or "").strip()
    if not key:
        raise RuntimeError("Missing GEMINI_API_KEY for gemini-3.8-flash-tts")
    return key


def _style_for_line(line: dict, idx: int, total: int, single_narrator: bool) -> str:
    if line.get("style"):
        return str(line["style"]).strip()
    lid = str(line.get("id", "")).strip().lower()
    if lid in LINE_STYLE_BY_ID:
        return LINE_STYLE_BY_ID[lid]
    spk = str(line.get("speaker", "narrator")).strip().lower()
    if not single_narrator:
        if spk == "doubter":
            return "sarcastic amused doubter, crisp playful bite, around 172 words per minute"
        if spk == "hero":
            return "calm deadpan hero, quiet steady confidence, around 165 words per minute"
    if idx == 0:
        return LINE_STYLE_BY_ID["hook"]
    if idx == total - 1:
        return LINE_STYLE_BY_ID["end"]
    return DEFAULT_SINGLE_STYLE


def _decorate_inline_tags(text: str, line_id: str) -> str:
    """Add sparse, tasteful inline pacing cues (only where a real narrator pauses)."""
    t = re.sub(r"\s+", " ", text.strip())
    lid = line_id.lower()
    # Add one crisp beat before the mystery twist line — never spam <short pause> on every sentence!
    if lid in ("wait", "twist", "reveal"):
        if re.match(r"^(Wait|Then|Suddenly|But)\b", t):
            t = re.sub(r"^([A-Za-z]+)[.,…]*\s+", r"\1... <short pause> ", t, count=1)
        else:
            t = "<short pause> " + t
    elif lid == "pivot" and t.lower().startswith("you see"):
        t = re.sub(r"^(You see),?\s+", r"\1, ", t, count=1, flags=re.IGNORECASE)
    return t


def _norm_tok(s: str) -> str:
    clean = re.sub(r"[^a-z0-9]", "", s.lower())
    if clean in NUM_WORDS:
        return NUM_WORDS[clean]
    return clean


def _expand_script_tokens(tokens: list[str]) -> list[tuple[int, str]]:
    """Expand hyphenated tokens and digits into comparable normalized match units."""
    units: list[tuple[int, str]] = []
    for idx, tok in enumerate(tokens):
        parts = [p for p in re.split(r"[-—/]+", tok) if p.strip()]
        if not parts:
            parts = [tok]
        for p in parts:
            nt = _norm_tok(p)
            if nt:
                units.append((idx, nt))
    return units


def _align_transcript_to_lines(
    raw_lines: list[dict],
    whisper_words: list[tuple[str, float, float]],
    total_dur: float,
) -> list[dict]:
    """Align Whisper word timestamps monotonically onto exact original script tokens."""
    script_tokens: list[tuple[int, int, str]] = []  # (line_idx, word_idx_in_line, raw_token)
    for li, ln in enumerate(raw_lines):
        toks = [t for t in str(ln["vo"]).split() if t]
        for wi, tok in enumerate(toks):
            script_tokens.append((li, wi, tok))

    if not script_tokens:
        return []
    n_tok = len(script_tokens)

    # Expand Whisper words (splitting hyphen chunks like "-baked" stays intact as normalized text)
    wh_norm: list[tuple[str, float, float]] = []
    for w_txt, ws, we in whisper_words:
        nt = _norm_tok(w_txt)
        if nt:
            wh_norm.append((nt, max(0.0, float(ws)), max(0.0, float(we))))

    sc_norm = [_norm_tok(tok) for _, _, tok in script_tokens]

    starts: list[float | None] = [None] * n_tok
    ends: list[float | None] = [None] * n_tok

    if wh_norm:
        matcher = difflib.SequenceMatcher(
            a=sc_norm, b=[x[0] for x in wh_norm], autojunk=False
        )
        for tag, i1, i2, j1, j2 in matcher.get_opcodes():
            if tag == "equal":
                for off in range(i2 - i1):
                    starts[i1 + off] = wh_norm[j1 + off][1]
                    ends[i1 + off] = wh_norm[j1 + off][2]
            elif tag == "replace" and (j2 > j1):
                # Spread replaced span proportionally (handles "1938" <-> "nineteen thirty eight" or "sun-baked" <-> "sun -baked")
                t0 = wh_norm[j1][1]
                t1 = wh_norm[j2 - 1][2]
                cnt = i2 - i1
                step = max(0.04, (t1 - t0) / max(1, cnt))
                for off in range(cnt):
                    starts[i1 + off] = t0 + off * step
                    ends[i1 + off] = min(t1, t0 + (off + 1) * step)

    # Interpolate any unmatched tokens smoothly between known neighbors
    known = [i for i, v in enumerate(starts) if v is not None]
    if not known:
        step = max(0.18, (total_dur - 0.1) / max(1, n_tok))
        for i in range(n_tok):
            starts[i] = round(0.05 + i * step, 3)
            ends[i] = round(min(total_dur, starts[i] + step * 0.9), 3)
    else:
        first_k = known[0]
        if first_k > 0:
            t_end = starts[first_k] or 0.1
            step = max(0.04, t_end / (first_k + 1))
            for i in range(first_k):
                starts[i] = max(0.0, i * step)
                ends[i] = starts[i] + step * 0.9
        for a, b in zip(known, known[1:]):
            if b - a > 1:
                ta = ends[a] if ends[a] is not None else (starts[a] or 0.0) + 0.18
                tb = starts[b] if starts[b] is not None else ta + 0.25
                gap = max(0.05 * (b - a), tb - ta)
                step = gap / (b - a)
                for k in range(a + 1, b):
                    starts[k] = ta + (k - a - 1) * step
                    ends[k] = starts[k] + step * 0.88
        last_k = known[-1]
        if last_k < n_tok - 1:
            ta = ends[last_k] if ends[last_k] is not None else (starts[last_k] or 0.0) + 0.18
            rem = max(0.15, total_dur - 0.06 - ta)
            step = rem / (n_tok - 1 - last_k)
            for k in range(last_k + 1, n_tok):
                starts[k] = ta + (k - last_k - 1) * step
                ends[k] = min(total_dur, starts[k] + step * 0.9)

    # Enforce strict monotonic non-decreasing starts
    prev_t = 0.0
    for i in range(n_tok):
        s_val = max(prev_t, min(max(0.0, total_dur - 0.04), float(starts[i] or prev_t)))
        e_val = max(s_val + 0.04, min(total_dur, float(ends[i] or (s_val + 0.18))))
        starts[i] = round(s_val, 3)
        ends[i] = round(e_val, 3)
        prev_t = s_val

    # Group back into lines matching timing_raw.json schema
    per_line_words: list[list[dict]] = [[] for _ in raw_lines]
    per_line_ends: list[float] = [0.0] * len(raw_lines)
    for idx, (li, _wi, tok) in enumerate(script_tokens):
        per_line_words[li].append({"w": tok, "t": starts[idx]})
        per_line_ends[li] = max(per_line_ends[li], ends[idx])

    timed_lines: list[dict] = []
    for li, ln in enumerate(raw_lines):
        ws = per_line_words[li]
        l_start = ws[0]["t"] if ws else (timed_lines[-1]["end"] + 0.15 if timed_lines else 0.08)
        l_end = max(l_start + 0.25, per_line_ends[li] if ws else l_start + 0.8)
        timed_lines.append(
            {
                "id": ln["id"],
                "speaker": str(ln.get("speaker") or "narrator"),
                "voice": str(ln.get("_gemini_voice") or DEFAULT_TTS_VOICE),
                "text": str(ln["vo"]),
                "start": round(l_start, 3),
                "end": round(min(total_dur, l_end), 3),
                "words": ws,
            }
        )
    return timed_lines


def _wav_bytes_to_16k_float32(raw_bytes: bytes):
    import numpy as np
    from scipy.signal import resample_poly

    with wave.open(io.BytesIO(raw_bytes), "rb") as wf:
        sr = wf.getframerate()
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        frames = wf.readframes(wf.getnframes())
    if sw == 2:
        x = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    elif sw == 4:
        x = np.frombuffer(frames, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        raise RuntimeError(f"Unsupported WAV sample width: {sw}")
    if ch > 1:
        x = x.reshape(-1, ch).mean(axis=1)
    if sr != 16000:
        g = gcd(sr, 16000)
        x = resample_poly(x, 16000 // g, sr // g).astype(np.float32)
    return x


def _trim_outer_silence(raw_bytes: bytes, threshold_db: float = -44.0, keep_pad_s: float = 0.06) -> tuple[bytes, float]:
    """Trim ONLY leading/trailing dead air — NEVER shred internal narrative pauses!"""
    import numpy as np

    with wave.open(io.BytesIO(raw_bytes), "rb") as wf:
        sr = wf.getframerate()
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        frames = wf.readframes(wf.getnframes())
    if sw != 2:
        return raw_bytes, 0.0
    arr = np.frombuffer(frames, dtype=np.int16)
    mono = arr.reshape(-1, ch).mean(axis=1) if ch > 1 else arr.astype(np.float32)
    thresh = 32767.0 * (10.0 ** (threshold_db / 20.0))
    idx = np.where(np.abs(mono) >= thresh)[0]
    if idx.size == 0:
        return raw_bytes, 0.0
    pad = int(sr * keep_pad_s)
    i0 = max(0, int(idx[0]) - pad)
    i1 = min(len(mono), int(idx[-1]) + pad)
    if ch > 1:
        trimmed = arr.reshape(-1, ch)[i0:i1].reshape(-1)
    else:
        trimmed = arr[i0:i1]
    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setnchannels(ch)
        out.setsampwidth(sw)
        out.setframerate(sr)
        out.writeframes(trimmed.tobytes())
    return buf.getvalue(), i0 / float(sr)


def _tighten_long_pauses(
    raw_bytes: bytes,
    max_pause_s: float = 0.40,
    keep_pad_s: float = 0.08,
    threshold_db: float = -39.0,
) -> tuple[bytes, float]:
    """Gently cap overly long dead-air gaps (>max_pause_s) while keeping natural breaths & tails.

    Never touches intra-word speech or micro-pauses (<=max_pause_s). Uses a 20ms crossfade
    strictly inside the quiet floor so joins are 100% click-free.
    """
    import numpy as np

    with wave.open(io.BytesIO(raw_bytes), "rb") as wf:
        sr = wf.getframerate()
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        frames = wf.readframes(wf.getnframes())
    if sw != 2 or ch != 1:
        return raw_bytes, 0.0
    arr = np.frombuffer(frames, dtype=np.int16).astype(np.float32)
    win = max(1, int(sr * 0.01))
    n_win = len(arr) // win
    if n_win < 20:
        return raw_bytes, 0.0
    rms = np.sqrt(np.mean(arr[: n_win * win].reshape(n_win, win) ** 2, axis=1)) / 32768.0
    thresh = 10.0 ** (threshold_db / 20.0)
    is_quiet = rms < thresh

    max_keep = int(sr * max_pause_s)
    pad = int(sr * keep_pad_s)
    xf = min(int(sr * 0.02), max_keep // 4)
    chunks: list[np.ndarray] = []
    pos = 0
    saved = 0
    wi = 0
    while wi < n_win:
        if not is_quiet[wi]:
            wi += 1
            continue
        wj = wi
        while wj < n_win and is_quiet[wj]:
            wj += 1
        s0 = wi * win
        s1 = wj * win
        # Keep natural pauses (only tighten silence clearly longer than max_pause_s + 0.06s)
        if wi > 0 and wj < n_win and (s1 - s0) > max_keep + int(sr * 0.06):
            left_end = s0 + min(pad + (max_keep - 2 * pad) // 2, (s1 - s0) // 2)
            right_start = s1 - min(pad + (max_keep - 2 * pad) // 2, (s1 - s0) // 2)
            if right_start - left_end > xf * 2:
                seg_a = arr[pos:left_end].copy()
                seg_b_head = arr[right_start : right_start + xf].copy()
                if len(seg_a) >= xf and len(seg_b_head) == xf:
                    w_fade = np.linspace(0.0, 1.0, xf, dtype=np.float32)
                    seg_a[-xf:] = seg_a[-xf:] * (1.0 - w_fade) + seg_b_head * w_fade
                    chunks.append(seg_a)
                    pos = right_start + xf
                else:
                    chunks.append(arr[pos:left_end])
                    pos = right_start
                saved += (right_start - left_end)
        wi = wj
    chunks.append(arr[pos:])
    if saved <= 0:
        return raw_bytes, 0.0
    out_arr = np.clip(np.concatenate(chunks), -32768, 32767).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(sr)
        out.writeframes(out_arr.tobytes())
    return buf.getvalue(), saved / float(sr)


def _synth_gemini_audio(
    raw_lines: list[dict],
    voice: str,
    single_narrator: bool,
    model: str,
    api_key: str,
) -> tuple[bytes, list[dict]]:
    import concurrent.futures
    from google import genai

    client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
    content_items: list[dict] = []
    speakers_used: list[str] = []

    for idx, ln in enumerate(raw_lines):
        spk = str(ln.get("speaker") or "narrator").strip().lower()
        if spk not in DIALOGUE_VOICE_MAP:
            spk = "narrator"
        style = _style_for_line(ln, idx, len(raw_lines), single_narrator=single_narrator)
        txt = _decorate_inline_tags(str(ln["vo"]), str(ln["id"]))
        ann: dict = {"type": "speech_metadata", "style": style}
        if not single_narrator:
            ann["speaker"] = spk
            if spk not in speakers_used:
                speakers_used.append(spk)
            ln["_gemini_voice"] = voice if spk == "narrator" else DIALOGUE_VOICE_MAP[spk]
        else:
            ln["_gemini_voice"] = voice
        content_items.append({"type": "text", "text": txt, "annotations": [ann]})

    use_multi = (not single_narrator) and len(speakers_used) > 1
    if use_multi:
        speech_cfg: dict = {
            "speakers": [
                {"speaker": s, "voice": (voice if s == "narrator" else DIALOGUE_VOICE_MAP[s])}
                for s in speakers_used
            ]
        }
    else:
        speech_cfg = [{"voice": voice}]

    last_exc: Exception | None = None
    candidates = [voice] + [v for v in FALLBACK_TTS_VOICES if v != voice]
    for attempt in range(1, 5):
        try_voice = candidates[0] if attempt <= 2 else candidates[min(attempt - 2, len(candidates) - 1)]
        cur_cfg = (
            {"speakers": [{"speaker": s, "voice": (try_voice if s == "narrator" else DIALOGUE_VOICE_MAP[s])} for s in speakers_used]}
            if use_multi
            else [{"voice": try_voice}]
        )
        try:
            call_t0 = time.time()
            print(f"[tts_gemini] attempt {attempt}/4 calling {model} (voice={try_voice}, turns={len(content_items)})...", flush=True)
            pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
            try:
                fut = pool.submit(
                    client.interactions.create,
                    model=model,
                    input=[{"type": "user_input", "content": content_items}],
                    response_format={"type": "audio"},
                    generation_config={"speech_config": cur_cfg},
                )
                interaction = fut.result(timeout=95.0)
            finally:
                pool.shutdown(wait=False, cancel_futures=True)
            audio_b64 = interaction.output_audio.data
            if not audio_b64:
                raise RuntimeError("Empty output_audio.data from Gemini TTS")
            wav_bytes = base64.b64decode(audio_b64)
            print(f"[tts_gemini] received {len(wav_bytes)} bytes in {time.time() - call_t0:.1f}s", flush=True)
            if wav_bytes[:4] != b"RIFF":
                # Wrap raw 24kHz mono 16-bit PCM defensively
                buf = io.BytesIO()
                with wave.open(buf, "wb") as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(2)
                    wf.setframerate(24000)
                    wf.writeframes(wav_bytes)
                wav_bytes = buf.getvalue()
            if try_voice != voice:
                for ln in raw_lines:
                    if single_narrator or str(ln.get("speaker", "narrator")).lower() == "narrator":
                        ln["_gemini_voice"] = try_voice
            return wav_bytes, raw_lines
        except Exception as exc:
            last_exc = exc
            wait_s = min(15.0, 2.5 * attempt)
            print(f"[tts_gemini] retry {attempt}/4 (voice={try_voice}) after: {str(exc)[:180]}", flush=True)
            time.sleep(wait_s)
    raise RuntimeError(f"gemini-3.8-flash-tts failed after 4 attempts: {last_exc}") from last_exc


def _transcribe_words(wav_bytes: bytes) -> list[tuple[str, float, float]]:
    from faster_whisper import WhisperModel

    arr = _wav_bytes_to_16k_float32(wav_bytes)
    model = WhisperModel("base.en", device="cpu", compute_type="int8", cpu_threads=2)
    segments, _ = model.transcribe(arr, word_timestamps=True, beam_size=3, vad_filter=False)
    out: list[tuple[str, float, float]] = []
    for seg in segments:
        for w in (seg.words or []):
            out.append((str(w.word).strip(), float(w.start), float(w.end)))
    return out


def build_voice_gemini(
    script_path: Path,
    voice: str = DEFAULT_TTS_VOICE,
    single_narrator: bool = True,
    model: str = TTS_MODEL,
    api_key: str = "",
) -> None:
    key = _load_api_key(api_key)
    data = json.loads(script_path.read_text(encoding="utf-8"))
    raw_lines = [dict(l) for l in data["lines"]]

    t0 = time.time()
    print(f"[tts_gemini] Synthesizing {len(raw_lines)} lines in ONE cohesive take ({model}, voice={voice}, single_narrator={single_narrator})...", flush=True)
    raw_wav, raw_lines = _synth_gemini_audio(raw_lines, voice, single_narrator, model, key)
    trimmed_wav, _lead_cut = _trim_outer_silence(raw_wav, threshold_db=-44.0, keep_pad_s=0.06)
    trimmed_wav, paused_cut = _tighten_long_pauses(trimmed_wav, max_pause_s=0.40, keep_pad_s=0.08, threshold_db=-39.0)
    if paused_cut > 0.05:
        print(f"[tts_gemini] Tightened {paused_cut:.2f}s of excess inter-turn dead air (kept <=0.40s natural breaths)", flush=True)

    # Save 44.1kHz mono 16-bit WAV (lossless for fit.py!) + voice_raw.mp3 (legacy compat)
    tmp_in = Path("_gemini_tts_tmp.wav")
    tmp_in.write_bytes(trimmed_wav)
    try:
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(tmp_in), "-ar", "44100", "-ac", "1", "-c:a", "pcm_s16le", "voice_raw.wav"],
            check=True,
        )
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", "voice_raw.wav", "-codec:a", "libmp3lame", "-b:a", "192k", "voice_raw.mp3"],
            check=True,
        )
    finally:
        if tmp_in.exists():
            tmp_in.unlink()

    with wave.open("voice_raw.wav", "rb") as wf:
        total_dur = wf.getnframes() / float(wf.getframerate())

    print(f"[tts_gemini] Audio ready ({total_dur:.2f}s in {time.time() - t0:.1f}s); aligning word timestamps via faster-whisper...", flush=True)
    t1 = time.time()
    aligned_wav_bytes = Path("voice_raw.wav").read_bytes()
    whisper_words = _transcribe_words(aligned_wav_bytes)
    timed_lines = _align_transcript_to_lines(raw_lines, whisper_words, total_dur)

    # Clean internal keys & report pace
    total_words = sum(len(str(l["vo"]).split()) for l in raw_lines)
    wpm = total_words / max(total_dur, 0.1) * 60.0
    timing_obj = {
        "engine": "gemini",
        "model": model,
        "voice": voice,
        "singleNarrator": bool(single_narrator),
        "duration": round(total_dur, 3),
        "lines": timed_lines,
    }
    Path("timing_raw.json").write_text(json.dumps(timing_obj, indent=1, ensure_ascii=False), encoding="utf-8")
    for l in timed_lines:
        ld = max(0.01, l["end"] - l["start"])
        wc = len(l["text"].split())
        print(f"  {l['id']:8s} ({l['voice']}): {l['start']:5.2f}-{l['end']:5.2f}s ({wc / ld * 60:3.0f} WPM) {l['text']}")
    print(f"[tts_gemini] aligned {len(whisper_words)} whisper tokens in {time.time() - t1:.2f}s | raw={total_dur:.2f}s | {total_words} words | {wpm:.1f} WPM")


def main() -> None:
    ap = argparse.ArgumentParser(description="Expressive Gemini 3.8 Flash TTS narrator + word aligner")
    ap.add_argument("--script", default="script.json")
    ap.add_argument("--voice", default=DEFAULT_TTS_VOICE)
    ap.add_argument("--model", default=TTS_MODEL)
    ap.add_argument("--api-key", default="")
    ap.add_argument("--multi-speaker", action="store_true", help="Use distinct Gemini voices for doubter/hero lines")
    args = ap.parse_args()
    build_voice_gemini(
        script_path=Path(args.script),
        voice=args.voice,
        single_narrator=not args.multi_speaker,
        model=args.model,
        api_key=args.api_key,
    )


if __name__ == "__main__":
    main()
