"""End-to-end episode builder: free TTS -> tempo fit -> captions -> 3D render -> audio mux.

Runs inside an episode folder (e.g. `episodes/2026-12-07-example`) or given `--episode <slug>`.

Usage:
    python3 tools/build_episode.py --episode <slug> [--stills 1 5 12] [--target 60]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import wave
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
TOOLS_DIR = REPO_ROOT / "tools"
ENGINE_DIR = REPO_ROOT / "engine"
EPISODES_DIR = REPO_ROOT / "episodes"


def generate_music_bed(out_wav: Path, duration: float, sr: int = 44100) -> None:
    """Synthesize a clean, subtle cinematic background pulse + pad with numpy."""
    import numpy as np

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


def sanitize_filename(name: str, max_len: int = 95) -> str:
    """Turn a video title into a clean cross-platform/Google Drive filename stem."""
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', " ", name)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rsplit(" ", 1)[0].strip(" .") or cleaned[:max_len]
    return cleaned or "short_video"


def get_episode_metadata(script: dict, episode_slug: str) -> tuple[str, str]:
    """Return (title, description) from script.json with clean fallbacks."""
    title = str(script.get("title") or script.get("topic") or episode_slug).strip()
    desc = str(script.get("description") or "").strip()
    if not desc:
        topic = str(script.get("topic") or title).strip()
        summary_lines = " ".join(str(line.get("vo", "")).strip() for line in script.get("lines", []))
        parts = [topic]
        if summary_lines and summary_lines != topic:
            parts.append(summary_lines)
        source_url = str(script.get("sourceUrl") or "").strip()
        if source_url:
            parts.append(f"Source: {source_url}")
        parts.append("#Shorts #Animation #3DAnimation")
        desc = "\n\n".join(parts)
    return title, desc


def export_episode_assets(
    ep_dir: Path, episode_slug: str, final_mp4: Path, out_dir: Path | None
) -> dict[str, str]:
    """Save <Video Title>.mp4 and matching <Video Title>.txt (Title + Description)."""
    script = json.loads((ep_dir / "script.json").read_text(encoding="utf-8"))
    title, description = get_episode_metadata(script, episode_slug)
    stem = sanitize_filename(title)
    txt_body = f"Title:\n{title}\n\nDescription:\n{description}\n"

    out_dir_resolved = ep_dir / "out"
    out_dir_resolved.mkdir(parents=True, exist_ok=True)
    local_txt = out_dir_resolved / f"{stem}.txt"
    local_txt.write_text(txt_body, encoding="utf-8")

    manifest: dict[str, str] = {
        "title": title,
        "description": description,
        "stem": stem,
        "video": str(final_mp4),
        "txt": str(local_txt),
    }

    if out_dir is not None:
        out_dir.mkdir(parents=True, exist_ok=True)
        dst_mp4 = out_dir / f"{stem}.mp4"
        dst_txt = out_dir / f"{stem}.txt"
        if final_mp4.resolve() != dst_mp4.resolve():
            shutil.copy2(final_mp4, dst_mp4)
        dst_txt.write_text(txt_body, encoding="utf-8")
        manifest["video"] = str(dst_mp4)
        manifest["txt"] = str(dst_txt)
        print(f"Saved video to Drive/output: {dst_mp4}")
        print(f"Saved info TXT to Drive/output: {dst_txt}")

    (out_dir_resolved / "export_manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    return manifest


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
    ap.add_argument("--drive-dir", default="", help="Optional Google Drive folder to copy final <Title>.mp4 and <Title>.txt")
    ap.add_argument("--export-only", action="store_true", help="Skip rendering and only export existing final.mp4 + <Title>.txt")
    args = ap.parse_args()

    ep_dir = EPISODES_DIR / args.episode
    if not ep_dir.exists():
        raise SystemExit(f"Episode folder not found: {ep_dir}")

    final_mp4 = ep_dir / "final.mp4"
    if args.export_only:
        if not final_mp4.exists():
            raise SystemExit(f"Cannot export: {final_mp4} does not exist yet")
        export_episode_assets(
            ep_dir, args.episode, final_mp4, Path(args.drive_dir) if args.drive_dir else None
        )
        return

    # 1. Voice + word timings (reuse cached voice.wav + timing.json if script/voice/rate unchanged)
    script_file = ep_dir / "script.json"
    timing_file = ep_dir / "timing.json"
    voice_file = ep_dir / "voice.wav"
    meta_file = ep_dir / "out" / "voice_meta.json"
    voice_sig = {
        "script_sha": hashlib.sha256(script_file.read_bytes()).hexdigest(),
        "voice": args.voice,
        "rate": args.rate,
        "target": args.target,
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
        target = args.target if args.target > 0 else min(120.0, max(raw_dur, 12.0))
        run_step(
            [sys.executable, str(TOOLS_DIR / "fit.py"), "--target", f"{target:.2f}", "--max", "1.25", "--gap", "0.9"],
            cwd=ep_dir,
        )
        meta_file.parent.mkdir(parents=True, exist_ok=True)
        meta_file.write_text(json.dumps(voice_sig, indent=2), encoding="utf-8")

    timing = json.loads(timing_file.read_text(encoding="utf-8"))
    dur = float(timing["duration"])
    print(f"Episode duration: {dur:.2f}s", flush=True)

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

    export_episode_assets(
        ep_dir, args.episode, final_mp4, Path(args.drive_dir) if args.drive_dir else None
    )


if __name__ == "__main__":
    main()
