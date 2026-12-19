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


def generate_story_audio(
    out_wav: Path,
    duration: float,
    story: dict,
    timing: dict,
    sr: int = 48000,
    music_mode: str = "soft",
) -> None:
    """Render a warm, clean stereo storytelling bed + soft SFX using upstream physical-modeling DSP.

    Eliminates phase-discontinuous FM chirps, hard chord cuts, and harsh white-noise hiss.
    """
    import numpy as np

    audio_lib = str(REPO_ROOT / "upstream-2d" / "templates" / "audio")
    if audio_lib not in sys.path:
        sys.path.insert(0, audio_lib)
    import dsp as D  # noqa: E402
    import instruments as I  # noqa: E402
    import sfx_gen as G  # noqa: E402

    sr = D.SR  # 48000 Hz
    n = D.ns(duration)
    r = D.rng(42)

    music_bus = np.zeros((2, n), dtype=np.float64)
    sfx_bus = np.zeros((2, n), dtype=np.float64)

    if music_mode != "none":
        # Warm nostalgic storytelling progression: Fmaj7 -> Dm7 -> Bbmaj7 -> C6 (4.0s bars, smooth crossfade)
        prog = [
            (53, [53, 57, 60, 64]),  # Fmaj7
            (50, [50, 53, 57, 60]),  # Dm7
            (46, [46, 50, 53, 57]),  # Bbmaj7
            (48, [48, 52, 55, 57]),  # C6
        ]
        bar_len = 4.0
        n_bars = int(np.ceil(duration / bar_len))
        for bi in range(n_bars):
            t0 = bi * bar_len
            bass_m, chord_ms = prog[bi % len(prog)]
            # Soft warm detuned pad overlapping softly into next bar (zero clicks)
            pad_dur = min(bar_len + 0.15, max(0.5, duration - t0))
            pad_s = I.pad(
                [I.m2f(m) for m in chord_ms],
                pad_dur,
                vel=0.34,
                r=D.rng(100 + bi),
                att=min(0.95, pad_dur * 0.45),
                rel=1.15,
                warm=460.0,
                detune=4.0,
            )
            D.place(music_bus, pad_s, t0, gain=0.45)

            # Gentle fingerpicked low-passed pizzicato notes (2 notes per second, breathing space)
            arp_order = [0, 2, 1, 3, 2, 1, 0, 2]
            for step, ci in enumerate(arp_order):
                tn = t0 + step * 0.5
                if tn >= duration - 0.6:
                    break
                note_m = bass_m if step == 0 else chord_ms[ci] + 12
                pl = I.pluck(I.m2f(note_m), vel=0.34 if step == 0 else 0.20, r=D.rng(500 + bi * 10 + step), dur=1.25, bright=0.18)
                D.place(music_bus, D.pan(pl, -0.22 if step % 2 == 0 else 0.22), tn, gain=0.22)

        # Gentle hall reverb + voice-pocket EQ carve + mellow top-end rolloff
        hall = D.make_ir(1.35, 19, pre=0.015, hf=1.8)
        music_bus = music_bus * 0.78 + D.convolve_st(music_bus.mean(0), hall) * 0.34
        music_bus = D.peq(music_bus, 1450.0, -4.5, q=0.8)
        music_bus = D.lp(D.hp(music_bus, 55.0, 2), 2800.0, 2)

        # Normalize music gently to soft bed level (never overwhelms speech)
        m_rms = float(np.sqrt(np.mean(music_bus * music_bus))) + 1e-8
        music_bus *= 0.018 / m_rms

    # Subtle, warm, ear-friendly story SFX synced to real beats (NO white-noise sizzle, NO FM chirps!)
    lines_map = {l["id"]: l for l in (timing.get("lines") or [])}
    prev_world = story.get("world")
    for idx, s in enumerate(story.get("shots") or []):
        ln = lines_map.get(s.get("lineId"))
        t0 = float(s.get("t0", ln["start"] if ln else 0.0))
        w = s.get("world") or prev_world
        cam = s.get("cam") or {}
        preset = cam if isinstance(cam, str) else cam.get("preset", "")
        if w != prev_world or preset == "whip_pan":
            wh = G.whoosh(0.52, D.rng(700 + idx), peak=0.14, f_lo=170, f_hi=880, width=0.95, tail=0.20, air=0.015)
            wh = D.lp(wh, 1500.0, 2)
            D.place(sfx_bus, D.pan(wh, 0.0), max(0.0, t0 - 0.06), gain=0.06)
        cast_map = s.get("cast") or {}
        if any(a.get("glow") for a in cast_map.values()):
            for k, m in enumerate([65, 69, 72]):  # warm Fmaj shimmer on "You see," reveal
                vb = I.vibes(I.m2f(m), vel=0.35, r=D.rng(820 + idx * 5 + k), dur=1.6, trem_depth=0.18)
                D.place(sfx_bus, D.pan(D.lp(vb, 3200.0, 1), (k - 1) * 0.25), t0 + 0.06 + k * 0.06, gain=0.14)
        if any(a.get("bubble") in ("!", "?", "*", "i") for a in cast_map.values()):
            vb = I.vibes(I.m2f(77), vel=0.28, r=D.rng(900 + idx), dur=0.45, damp=0.18, trem_depth=0.0)
            D.place(sfx_bus, D.pan(D.lp(vb, 2400.0, 1), 0.15), t0 + 0.08, gain=0.09)
        for p_idx, pa in enumerate((s.get("propAnims") or {}).values()):
            if pa.get("burst") or pa.get("effect") == "smash":
                th = I.timpani(I.m2f(41), vel=0.55, r=D.rng(950 + idx + p_idx), dur=0.95)
                D.place(sfx_bus, D.pan(D.lp(th, 550.0, 2), 0.0), t0 + 0.34, gain=0.18)
                crack = D.lp(D.colored(D.ns(0.22), D.rng(980 + idx), 1.2), 1400.0, 2) * np.exp(-D.tt(0.22) / 0.055)
                D.place(sfx_bus, D.pan(crack, 0.05), t0 + 0.34, gain=0.05)
        prev_world = w

    mix = music_bus + sfx_bus
    # Smooth master fade-in / fade-out
    t_arr = np.arange(n, dtype=np.float64) / sr
    fade = np.minimum(1.0, np.minimum(t_arr / 0.75, np.maximum(0.0, (duration - t_arr) / 1.1)))
    mix *= fade[None, :]
    mix = np.nan_to_num(mix, nan=0.0, posinf=0.0, neginf=0.0)
    peak = float(np.max(np.abs(mix))) + 1e-8
    if peak > 0.38:
        mix *= 0.38 / peak
    pcm = np.clip(mix.T * 32767.0, -32767, 32767).astype(np.int16)

    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(2)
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
    ap.add_argument("--music", default="soft", choices=["soft", "none"], help="Background music mode (soft warm bed or none)")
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
    generate_story_audio(music_wav, dur + 0.5, story, timing, music_mode=args.music)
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
            "[3:a][vsc]sidechaincompress=threshold=0.03:ratio=1.8:attack=40:release=400[bg];"
            "[vmix][bg]amix=inputs=2:duration=first:weights=1 0.85,loudnorm=I=-14:TP=-1.5:LRA=9[a]",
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
