"""End-to-end episode builder: free TTS -> tempo fit -> captions -> 3D render -> audio mux.

Runs inside an episode folder (e.g. `episodes/2026-12-07-example`) or given `--episode <slug>`.

Usage:
    python3 tools/build_episode.py --episode <slug> [--stills 1 5 12] [--target 60]
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import shutil
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parent.parent
TOOLS_DIR = REPO_ROOT / "tools"
ENGINE_DIR = REPO_ROOT / "engine"
EPISODES_DIR = REPO_ROOT / "episodes"


def generate_music_bed(out_wav: Path, duration: float, sr: int = 44100) -> None:
    """Synthesize a clean, subtle cinematic background pulse + pad with numpy."""
    n = int(duration * sr)
    t = np.arange(n, dtype=np.float32) / sr

    # Warm minor chord progression (Am - F - C - G every 4s)
    chords = [
        (220.0, 261.63, 329.63),
        (174.61, 220.0, 261.63),
        (130.81, 196.0, 261.63),
        (196.0, 246.94, 293.66),
    ]
    bar = (t // 4.0).astype(int) % len(chords)
    pad = np.zeros(n, dtype=np.float32)
    for idx, freqs in enumerate(chords):
        mask = bar == idx
        if not np.any(mask):
            continue
        tm = t[mask]
        chord = sum(np.sin(2 * np.pi * f * tm) for f in freqs) / 3.0
        pad[mask] = chord * 0.28

    # Soft rhythmic pulse (120 BPM)
    beat_phase = (t * 2.0) % 1.0
    kick_env = np.exp(-beat_phase * 14.0)
    kick = np.sin(2 * np.pi * (58.0 + 40.0 * np.exp(-beat_phase * 20.0)) * t) * kick_env * 0.32

    # Gentle fade in/out
    fade = np.minimum(1.0, np.minimum(t / 0.8, np.maximum(0.0, (duration - t) / 1.2)))
    mix = np.tanh((pad + kick) * 0.75) * fade * 0.14
    pcm = np.clip(mix * 32767.0, -32767, 32767).astype(np.int16)

    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def run_step(cmd: list[str], cwd: Path, env: dict[str, str] | None = None) -> None:
    print("+", " ".join(cmd), flush=True)
    subprocess.run(cmd, cwd=str(cwd), env=env, check=True)


def main() -> None:
    ap = argparse.ArgumentParser(description="Build complete 3D animated short episode")
    ap.add_argument("--episode", required=True, help="Folder name inside episodes/")
    ap.add_argument("--voice", default="en-US-AndrewMultilingualNeural")
    ap.add_argument("--rate", default="+6%")
    ap.add_argument("--target", type=float, default=0.0, help="Target duration (0 = auto up to 120s)")
    ap.add_argument("--cap-y", type=float, default=0.78, help="Caption vertical position")
    ap.add_argument("--width", type=int, default=1080)
    ap.add_argument("--height", type=int, default=1920)
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--stills", nargs="*", type=float, default=None, help="Only render preview stills at these seconds")
    ap.add_argument("--drive-dir", default="", help="Optional Google Drive folder to copy final.mp4")
    args = ap.parse_args()

    ep_dir = EPISODES_DIR / args.episode
    if not ep_dir.exists():
        raise SystemExit(f"Episode folder not found: {ep_dir}")

    # 1. Voice + word timings (unless voice.wav + timing.json already exist and script.json isn't newer)
    script_file = ep_dir / "script.json"
    timing_file = ep_dir / "timing.json"
    voice_file = ep_dir / "voice.wav"

    run_step(
        [sys.executable, str(TOOLS_DIR / "tts_free.py"), "--script", "script.json", "--voice", args.voice, "--rate", args.rate],
        cwd=ep_dir,
    )
    raw_timing = json.loads((ep_dir / "timing_raw.json").read_text(encoding="utf-8"))
    raw_dur = float(raw_timing["duration"])
    target = args.target if args.target > 0 else min(120.0, max(raw_dur, 12.0))
    run_step(
        [sys.executable, str(TOOLS_DIR / "fit.py"), "--target", f"{target:.2f}", "--max", "1.25", "--gap", "0.9"],
        cwd=ep_dir,
    )
    timing = json.loads(timing_file.read_text(encoding="utf-8"))
    dur = float(timing["duration"])
    print(f"Episode duration: {dur:.2f}s")

    env = os.environ.copy()
    if os.path.exists("/tmp/10_nvidia.json") and env.get("WEBGL_SWIFTSHADER") != "1":
        env["__EGL_VENDOR_LIBRARY_FILENAMES"] = "/tmp/10_nvidia.json"
    if os.path.exists("/usr/bin/google-chrome") and not env.get("CHROME"):
        env["CHROME"] = "/usr/bin/google-chrome"
    env["PAGE"] = "episode.html"
    env["XQ"] = f"&ep={args.episode}"
    env["CAP_Y"] = str(args.cap_y)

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

    # 2. Captions overlay (.mov with alpha)
    run_step([sys.executable, str(TOOLS_DIR / "captions.py")], cwd=ep_dir, env=env)

    # 3. 3D video render
    raw_mp4 = ep_dir / "out" / "raw_video.mp4"
    run_step(
        ["node", "render.cjs", f"{rel_ep}/out/raw_video.mp4", str(args.width), str(args.height), str(args.fps)],
        cwd=ENGINE_DIR,
        env=env,
    )

    # 4. Subtle background music + voice + captions overlay + loudness normalization
    music_wav = ep_dir / "out" / "music_bed.wav"
    generate_music_bed(music_wav, dur + 0.5)
    final_mp4 = ep_dir / "final.mp4"

    run_step(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-i",
            str(raw_mp4),
            "-i",
            str(ep_dir / "cap" / "overlay.mov"),
            "-i",
            str(voice_file),
            "-i",
            str(music_wav),
            "-filter_complex",
            "[0:v][1:v]overlay=0:0:shortest=1[v];"
            "[2:a]asplit=2[vsc][vmix];"
            "[3:a][vsc]sidechaincompress=threshold=0.02:ratio=6:attack=30:release=350[bg];"
            "[vmix][bg]amix=inputs=2:duration=first:weights=1 0.55,loudnorm=I=-14:TP=-1.5:LRA=11[a]",
            "-map",
            "[v]",
            "-map",
            "[a]",
            "-c:v",
            "libx264",
            "-crf",
            "19",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-shortest",
            str(final_mp4),
        ],
        cwd=ep_dir,
    )

    size_mb = final_mp4.stat().st_size / (1024 * 1024)
    print(f"Final video ready: {final_mp4} ({size_mb:.2f} MB)")

    if args.drive_dir:
        os.makedirs(args.drive_dir, exist_ok=True)
        stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        dst = Path(args.drive_dir) / f"{args.episode}_{stamp}.mp4"
        shutil.copy2(final_mp4, dst)
        print(f"Copied permanently to Drive: {dst}")


if __name__ == "__main__":
    main()
