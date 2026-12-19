"""End-to-end builder for RicksClips3000-style 3D story Shorts (story.html engine).

Adds tight narrative pacing, procedural cartoon SFX cues (whoosh/pop/ding/thud),
warm story music bed, bold word-by-word captions, and <Video Title>.mp4 + .txt export.

Usage:
    python3 tools/build_story.py --episode <slug> [--stills 2 14 28] [--drive-dir ...]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import wave
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
TOOLS_DIR = REPO_ROOT / "tools"
ENGINE_DIR = REPO_ROOT / "engine"
EPISODES_DIR = REPO_ROOT / "episodes"

sys.path.insert(0, str(TOOLS_DIR))
from build_episode import export_episode_assets, run_step  # noqa: E402


def generate_story_audio(out_wav: Path, duration: float, story: dict, timing: dict, sr: int = 44100) -> None:
    """Synthesize a cinematic story music bed + subtle procedural SFX synced to story beats."""
    import numpy as np

    n = int(duration * sr)
    t = np.arange(n, dtype=np.float32) / sr

    # 1. Warm storytelling underscore (Dm -> Bb -> F -> C progression, light ticking pulse)
    chords = [
        (146.83, 174.61, 220.00),
        (116.54, 146.83, 174.61),
        (174.61, 220.00, 261.63),
        (130.81, 164.81, 196.00),
    ]
    bar = (t // 3.5).astype(int) % len(chords)
    pad = np.zeros(n, dtype=np.float32)
    for idx, freqs in enumerate(chords):
        m = bar == idx
        if np.any(m):
            tm = t[m]
            pad[m] = sum(np.sin(2 * np.pi * f * tm) for f in freqs) / 3.0 * 0.25

    beat_ph = (t * 2.15) % 1.0
    kick = np.sin(2 * np.pi * (55.0 + 38.0 * np.exp(-beat_ph * 22.0)) * t) * np.exp(-beat_ph * 16.0) * 0.28
    plucked = np.sin(2 * np.pi * (293.66 * np.where((t // 0.465).astype(int) % 2 == 0, 1.0, 1.189)) * t) * np.exp(-((t % 0.465) * 14.0)) * 0.11
    mix = (pad + kick + plucked) * 0.42

    # 2. Procedural SFX helpers
    rng = np.random.default_rng(7)

    def add_whoosh(t0: float, dur_s: float = 0.36, gain: float = 0.44) -> None:
        i0 = max(0, int(t0 * sr))
        ln = min(n - i0, int(dur_s * sr))
        if ln <= 10:
            return
        local_t = np.linspace(0, 1, ln, dtype=np.float32)
        noise = rng.normal(0, 1, ln).astype(np.float32)
        # Moving lowpass-like sweep via cumulative smooth envelope
        env = np.maximum(0.0, np.sin(np.pi * local_t)) ** 1.6
        smooth = np.convolve(noise, np.ones(18, dtype=np.float32) / 18.0, mode="same")
        mix[i0 : i0 + ln] += smooth * env * gain

    def add_pop(t0: float, gain: float = 0.46) -> None:
        i0 = max(0, int(t0 * sr))
        ln = min(n - i0, int(0.11 * sr))
        if ln <= 10:
            return
        lt = np.arange(ln, dtype=np.float32) / sr
        freq = 320.0 + 520.0 * np.exp(-lt * 32.0)
        wave_s = np.sin(2 * np.pi * np.cumsum(freq) / sr) * np.exp(-lt * 38.0)
        mix[i0 : i0 + ln] += wave_s * gain

    def add_ding(t0: float, gain: float = 0.42) -> None:
        i0 = max(0, int(t0 * sr))
        ln = min(n - i0, int(0.55 * sr))
        if ln <= 10:
            return
        lt = np.arange(ln, dtype=np.float32) / sr
        s = (np.sin(2 * np.pi * 880.0 * lt) + 0.45 * np.sin(2 * np.pi * 1318.5 * lt)) * np.exp(-lt * 5.2)
        mix[i0 : i0 + ln] += s * gain

    def add_thud(t0: float, gain: float = 0.50) -> None:
        i0 = max(0, int(t0 * sr))
        ln = min(n - i0, int(0.28 * sr))
        if ln <= 10:
            return
        lt = np.arange(ln, dtype=np.float32) / sr
        s = np.sin(2 * np.pi * (48.0 + 62.0 * np.exp(-lt * 18.0)) * lt) * np.exp(-lt * 12.0)
        mix[i0 : i0 + ln] += s * gain

    def add_sizzle(t0: float, dur_s: float = 1.6, gain: float = 0.16) -> None:
        i0 = max(0, int(t0 * sr))
        ln = min(n - i0, int(dur_s * sr))
        if ln <= 10:
            return
        lt = np.linspace(0, 1, ln, dtype=np.float32)
        env = np.sin(np.pi * np.clip(lt, 0.0, 1.0))
        noise = rng.normal(0, 1, ln).astype(np.float32)
        hp = noise - np.convolve(noise, np.ones(6, dtype=np.float32) / 6.0, mode="same")
        mix[i0 : i0 + ln] += hp * env * gain

    def add_smash(t0: float, gain: float = 0.62) -> None:
        add_thud(t0, gain=gain)
        add_sizzle(t0, dur_s=0.45, gain=0.42)

    lines_map = {l["id"]: l for l in (timing.get("lines") or [])}
    prev_world = story.get("world")
    for s in (story.get("shots") or []):
        ln = lines_map.get(s.get("lineId"))
        t0 = float(s.get("t0", ln["start"] if ln else 0.0))
        w = s.get("world") or prev_world
        cam = s.get("cam") or {}
        preset = cam if isinstance(cam, str) else cam.get("preset", "")
        if w != prev_world or preset == "whip_pan":
            add_whoosh(max(0.0, t0 - 0.06))
        if preset == "dolly_zoom":
            add_thud(t0 + 0.05)
        cast_map = s.get("cast") or {}
        if any(a.get("bubble") in ("!", "?", "*", "i") for a in cast_map.values()):
            add_pop(t0 + 0.08)
        if any(a.get("glow") for a in cast_map.values()):
            add_ding(t0 + 0.08)
        if any(a.get("hop") for a in cast_map.values()):
            add_thud(t0 + 0.26, gain=0.28)
        for pa in (s.get("propAnims") or {}).values():
            eff = pa.get("effect", "")
            if eff == "pop_in" or pa.get("colorTo"):
                add_pop(t0 + 0.14)
            if pa.get("steam") or eff == "steam":
                add_sizzle(t0 + 0.2, dur_s=2.0)
            if pa.get("burst") or eff == "smash":
                add_smash(t0 + 0.35)
        prev_world = w

    fade = np.minimum(1.0, np.minimum(t / 0.4, np.maximum(0.0, (duration - t) / 0.8)))
    mix = np.nan_to_num(mix, nan=0.0, posinf=0.0, neginf=0.0)
    rms = float(np.sqrt(np.mean(mix * mix))) + 1e-6
    if rms < 0.055:
        mix = mix * min(3.0, 0.055 / rms)
    mix = np.nan_to_num(np.tanh(mix * 1.1) * fade * 0.82, nan=0.0, posinf=0.0, neginf=0.0)
    pcm = np.clip(mix * 32767.0, -32767, 32767).astype(np.int16)

    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def main() -> None:
    ap = argparse.ArgumentParser(description="Build a complete RicksClips3000-style 3D story Short")
    ap.add_argument("--episode", required=True, help="Folder name inside episodes/")
    ap.add_argument("--voice", default="en-US-AndrewMultilingualNeural")
    ap.add_argument("--rate", default="+10%", help="Crisp storytelling voice rate")
    ap.add_argument("--target", type=float, default=0.0)
    ap.add_argument("--cap-y", type=float, default=0.76)
    ap.add_argument("--width", type=int, default=1080)
    ap.add_argument("--height", type=int, default=1920)
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--stills", nargs="*", type=float, default=None)
    ap.add_argument("--drive-dir", default="")
    ap.add_argument("--export-only", action="store_true")
    args = ap.parse_args()

    ep_dir = EPISODES_DIR / args.episode
    if not ep_dir.exists():
        raise SystemExit(f"Episode folder not found: {ep_dir}")

    final_mp4 = ep_dir / "final.mp4"
    if args.export_only:
        if not final_mp4.exists():
            raise SystemExit(f"Cannot export: {final_mp4} does not exist yet")
        export_episode_assets(ep_dir, args.episode, final_mp4, Path(args.drive_dir) if args.drive_dir else None)
        return

    # 1. Voice + word timings (cached)
    script_file = ep_dir / "script.json"
    timing_file = ep_dir / "timing.json"
    voice_file = ep_dir / "voice.wav"
    meta_file = ep_dir / "out" / "voice_meta.json"
    voice_sig = {
        "script_sha": hashlib.sha256(script_file.read_bytes()).hexdigest(),
        "voice": args.voice,
        "rate": args.rate,
        "target": args.target,
        "gap": 0.35,
    }
    cache_hit = False
    if voice_file.exists() and timing_file.exists() and meta_file.exists():
        try:
            cache_hit = json.loads(meta_file.read_text(encoding="utf-8")) == voice_sig
        except Exception:
            cache_hit = False

    if cache_hit:
        print("Reusing cached voice.wav and timing.json", flush=True)
    else:
        run_step(
            [sys.executable, str(TOOLS_DIR / "tts_free.py"), "--script", "script.json", "--voice", args.voice, "--rate", args.rate],
            cwd=ep_dir,
        )
        raw_timing = json.loads((ep_dir / "timing_raw.json").read_text(encoding="utf-8"))
        raw_dur = float(raw_timing["duration"])
        target = args.target if args.target > 0 else min(120.0, max(raw_dur, 18.0))
        run_step(
            [sys.executable, str(TOOLS_DIR / "fit.py"), "--target", f"{target:.2f}", "--max", "1.28", "--gap", "0.35"],
            cwd=ep_dir,
        )
        meta_file.parent.mkdir(parents=True, exist_ok=True)
        meta_file.write_text(json.dumps(voice_sig, indent=2), encoding="utf-8")

    timing = json.loads(timing_file.read_text(encoding="utf-8"))
    story = json.loads((ep_dir / "story.json").read_text(encoding="utf-8"))
    dur = float(timing["duration"])
    print(f"Story duration: {dur:.2f}s", flush=True)

    env = os.environ.copy()
    if os.path.exists("/tmp/10_nvidia.json") and env.get("WEBGL_SWIFTSHADER") != "1":
        env["__EGL_VENDOR_LIBRARY_FILENAMES"] = "/tmp/10_nvidia.json"
    if os.path.exists("/usr/bin/google-chrome") and not env.get("CHROME"):
        env["CHROME"] = "/usr/bin/google-chrome"
    env["PAGE"] = "story.html"
    env["XQ"] = f"&ep={args.episode}"
    env["CAP_Y"] = str(args.cap_y)
    env["CAP_MODE"] = "phrase"

    rel_ep = f"../episodes/{args.episode}"
    if args.stills:
        w, h = min(540, args.width), min(960, args.height)
        run_step(
            ["node", "render.cjs", f"{rel_ep}/out/preview.mp4", str(w), str(h), str(args.fps), *[str(s) for s in args.stills]],
            cwd=ENGINE_DIR,
            env=env,
        )
        print("Preview stills saved in", ep_dir / "out")
        return

    # 2. Captions overlay
    run_step([sys.executable, str(TOOLS_DIR / "captions.py")], cwd=ep_dir, env=env)

    # 3. 3D story render via story.html
    raw_mp4 = ep_dir / "out" / "raw_video.mp4"
    run_step(
        ["node", "render.cjs", f"{rel_ep}/out/raw_video.mp4", str(args.width), str(args.height), str(args.fps)],
        cwd=ENGINE_DIR,
        env=env,
    )

    # 4. Story underscore + procedural SFX + voice + captions + loudness norm
    music_wav = ep_dir / "out" / "story_bed.wav"
    generate_story_audio(music_wav, dur + 0.5, story, timing)
    run_step(
        [
            "ffmpeg", "-v", "error", "-y",
            "-i", str(raw_mp4),
            "-i", str(ep_dir / "cap" / "overlay.mov"),
            "-i", str(voice_file),
            "-i", str(music_wav),
            "-filter_complex",
            "[0:v][1:v]overlay=0:0:shortest=1[v];"
            "[2:a]asplit=2[vsc][vmix];"
            "[3:a][vsc]sidechaincompress=threshold=0.04:ratio=2.6:attack=20:release=260[bg];"
            "[vmix][bg]amix=inputs=2:duration=first:weights=1 0.58,loudnorm=I=-14:TP=-1.5:LRA=9[a]",
            "-map", "[v]", "-map", "[a]",
            "-c:v", "libx264", "-crf", "19", "-preset", "veryfast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-shortest",
            str(final_mp4),
        ],
        cwd=ep_dir,
    )
    export_episode_assets(ep_dir, args.episode, final_mp4, Path(args.drive_dir) if args.drive_dir else None)
    print(f"Done story: {final_mp4}")


if __name__ == "__main__":
    main()
