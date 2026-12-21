"""End-to-end builder for RicksClips3000-style Director v2 3D story Shorts (story.html engine).

Upgrades:
- Multi-voice edge-tts acting (`narrator` / `hero` / `doubter`) + real `silenceremove` dead-air trim.
- Reveal-focused tempo fit (`--story-mode` dead-stop pause before `wait`/`pivot`, tight loop tail).
- Studio-grade physical-modeled audio bed (`upstream-2d/templates/audio/`): act-based music arc,
  0.38-0.48s dead-stop silence dropout before reveal, scene-specific ambience beds, 3-5 word-synced
  foley/SFX accents per 10s, airy EQ (no 2.8 kHz blanket!), word-timing look-ahead ducking,
  48 kHz stereo at -14 LUFS / <= -1.2 dBTP.
- Baked offscreen 2D-canvas animated captions (`&cap=1`) + single-pass `-c:v copy` mux (with
  `--legacy-caps` fallback to old `captions.py`).

Usage:
    python3 tools/build_story.py --episode <slug> [--stills 2 14 28] [--drive-dir ...]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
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

KEYWORD_SFX_MAP: tuple[tuple[tuple[str, ...], str], ...] = (
    (("smash", "smashed", "shatter", "crash", "slam"), "smash"),
    (("crack", "cracked", "snap", "snapped", "split"), "crack"),
    (("steam", "steaming", "boil", "sizzle", "hiss"), "steam"),
    (("melt", "melting", "melted", "puddle", "sweat", "drip"), "melt"),
    (("paint", "painted", "tar", "chalk", "brush", "slapped", "coat"), "brush"),
    (("pour", "poured", "tea", "spill"), "pour"),
    (("splash", "dunk", "plunge", "river", "wave"), "splash"),
    (("coin", "coins", "gold", "wallet", "cash", "bet", "wager", "pocketed"), "coins"),
    (("roar", "roared", "laugh", "laughed", "cackle", "mock"), "laugh"),
    (("hammer", "nail", "nailed", "pound"), "hammer"),
    (("bubble", "bubbles", "fizz"), "bubbles"),
    (("gasp", "shock", "freeze", "wait"), "gasp"),
)


def _detect_reveal_line_id(lines: list[dict], shots: list[dict]) -> str:
    for s in shots:
        if s.get("musicMood") == "dropout" and s.get("lineId"):
            return str(s["lineId"])
    ids = [str(l.get("id", "")) for l in lines]
    for cand in ("wait", "pivot", "twist", "reveal"):
        if cand in ids and ids.index(cand) > 0:
            return cand
    return ""


def _resolve_word_time(line_obj: dict | None, word_hint: str, frac_hint: float, fallback_t: float) -> float:
    if not line_obj:
        return fallback_t
    start = float(line_obj.get("start", fallback_t))
    end = float(line_obj.get("end", start + 2.0))
    hint = re.sub(r"[^a-z0-9]", "", (word_hint or "").lower())
    if hint:
        for w in line_obj.get("words") or []:
            tok = re.sub(r"[^a-z0-9]", "", str(w.get("w", "")).lower())
            if tok and (tok == hint or tok.startswith(hint) or hint.startswith(tok)):
                return float(w["t"])
    frac = max(0.0, min(0.95, float(frac_hint)))
    return start + (end - start) * frac


def _loop_stereo_bed(seg, target_n: int, xfade_n: int, np):
    """Crossfade-loop a stereo ambience tile seamlessly to `target_n` samples."""
    seg_n = seg.shape[1]
    if seg_n >= target_n:
        return seg[:, :target_n].copy()
    xf = min(xfade_n, seg_n // 4)
    out = np.zeros((2, target_n), dtype=np.float64)
    pos = 0
    first = True
    while pos < target_n:
        if not first and xf > 0 and pos >= xf:
            w = np.linspace(0.0, 1.0, xf)
            out[:, pos - xf: pos] = out[:, pos - xf: pos] * (1.0 - w[None, :]) + seg[:, :xf] * w[None, :]
            rem = min(seg_n - xf, target_n - pos)
            if rem > 0:
                out[:, pos: pos + rem] = seg[:, xf: xf + rem]
            pos += rem
        else:
            take = min(seg_n, target_n - pos)
            out[:, pos: pos + take] = seg[:, :take]
            pos += take
        first = False
    return out


def _build_word_duck_curve(n: int, sr: int, timing: dict, depth_db: float, np, D) -> object:
    """Smooth look-ahead word-timing ducking curve (mix.py pattern, zero pumping!)."""
    words = [w for l in (timing.get("lines") or []) for w in (l.get("words") or [])]
    if not words:
        return np.ones(n, dtype=np.float64)
    spans: list[list[float]] = []
    for i, w in enumerate(words):
        s = float(w["t"])
        next_t = float(words[i + 1]["t"]) if i + 1 < len(words) else s + 0.32
        e = min(next_t, s + 0.36)
        if spans and s - spans[-1][1] < 0.28:
            spans[-1][1] = max(spans[-1][1], e)
        else:
            spans.append([s, e])
    ctrl = 200
    dur = n / float(sr)
    nc = int(dur * ctrl) + 2
    va = np.zeros(nc, dtype=np.float64)
    for s, e in spans:
        a = max(0, int((s - 0.08) * ctrl))
        b = min(nc, int((e + 0.10) * ctrl))
        va[a:b] = 1.0
    ka = 1.0 - np.exp(-1.0 / (0.06 * ctrl))
    kr = 1.0 - np.exp(-1.0 / (0.38 * ctrl))
    env = np.zeros(nc, dtype=np.float64)
    cur = 0.0
    for i in range(nc):
        tgt = va[i]
        cur += (tgt - cur) * (ka if tgt > cur else kr)
        env[i] = cur
    t_ctrl = np.arange(nc, dtype=np.float64) / ctrl
    t_audio = np.arange(n, dtype=np.float64) / sr
    db_curve = np.interp(t_audio, t_ctrl, depth_db * env)
    return 10.0 ** (db_curve / 20.0)


def _synth_sfx_event(kind: str, seed: int, G, I, D, np):
    """Synthesize a crisp, airy physical-modeled SFX event (returns mono/stereo array)."""
    r = D.rng(seed)
    if kind == "whoosh":
        return D.pan(G.whoosh(0.46, r, peak=0.12, f_lo=220, f_hi=1900, width=0.85, tail=0.16, air=0.14), 0.0)
    if kind == "pop":
        y = I.glock(I.m2f(79), vel=0.38, r=r, dur=0.35) * 0.6 + D.lp(r.standard_normal(D.ns(0.35)), 900, 1) * np.exp(-D.tt(0.35) / 0.014) * 0.25
        return D.pan(y, 0.12)
    if kind == "ding":
        return D.pan(I.triangle(vel=0.45, r=r, dur=0.95, f=1480.0), 0.18)
    if kind == "reveal":
        buf = np.zeros((2, D.ns(1.8)), dtype=np.float64)
        for k, m in enumerate((65, 69, 72, 76)):
            vb = I.vibes(I.m2f(m), vel=0.42, r=D.rng(seed + k * 7), dur=1.45, trem_depth=0.20)
            D.place(buf, D.pan(vb, (k - 1.5) * 0.25), k * 0.055, gain=0.48)
        return buf
    if kind == "smash":
        buf = np.zeros((2, D.ns(1.3)), dtype=np.float64)
        D.place(buf, D.pan(G.wood_crack(r), 0.0), 0.0, gain=0.55)
        D.place(buf, D.pan(I.timpani(I.m2f(41), vel=0.65, r=D.rng(seed + 1), dur=1.0), 0.0), 0.0, gain=0.50)
        return buf
    if kind == "crack":
        return D.pan(G.timber_tear(r, dur=0.48), 0.05)
    if kind == "hammer":
        return D.pan(G.hammer_hit(r, big=0.9), 0.15)
    if kind == "steam":
        dur = 0.85
        n = D.ns(dur)
        t = D.tt(dur)
        env = np.sin(np.pi * np.clip(t / dur, 0.0, 1.0)) ** 1.6
        puff = D.bp(D.colored(n, r, 0.4), 700.0, 3400.0, 2) * env * 0.55
        return D.pan(D.fades(puff, 0.04, 0.12), 0.08)
    if kind in ("melt", "bubbles"):
        dur = 0.75
        bub = G.bubbles(dur, r, 24.0, f_lo=480, f_hi=2200, tau=(0.009, 0.028), rise=(6, 15))
        return D.pan(D.fades(bub, 0.02, 0.08), -0.08)
    if kind == "brush":
        dur = 0.42
        sw = I.brush(vel=0.72, r=r, dur=dur, swish=True)
        return D.pan(D.bp(sw, 500.0, 4600.0, 1) * 1.1, 0.0)
    if kind == "pour":
        dur = 0.78
        n = D.ns(dur)
        t = D.tt(dur)
        env = np.clip(t / 0.06, 0.0, 1.0) * np.exp(-np.maximum(0.0, t - 0.55) / 0.12)
        stream = D.bp(D.colored(n, r, 0.6), 450.0, 3200.0, 1) * env * 0.35
        bub = G.bubbles(dur, r, 45.0, f_lo=520, f_hi=2600, tau=(0.006, 0.02), env=env, rise=(8, 18)) * 0.55
        return D.pan(stream + bub, -0.05)
    if kind == "splash":
        return D.pan(G.splash_big(r), 0.0)
    if kind == "coins":
        buf = np.zeros((2, D.ns(0.65)), dtype=np.float64)
        for k in range(4):
            ck = G.clink(D.rng(seed + k * 13), f0=r.uniform(2600.0, 4400.0), dur=0.18, bright=1.2)
            D.place(buf, D.pan(ck, r.uniform(-0.35, 0.35)), k * 0.065, gain=0.65 * (0.85 ** k))
        return buf
    if kind == "laugh":
        buf = np.zeros((2, D.ns(0.7)), dtype=np.float64)
        for k in range(3):
            o = G.oof(D.rng(seed + k * 17), kind="oh", base=r.uniform(135.0, 185.0))
            D.place(buf, D.pan(o, 0.22), k * 0.16, gain=0.35 * (0.85 ** k))
        return buf
    if kind == "thud":
        return D.pan(G.push_thump(r), 0.0)
    if kind == "heartbeat":
        buf = np.zeros((2, D.ns(0.65)), dtype=np.float64)
        for dt, g in ((0.0, 0.9), (0.24, 0.6)):
            t = D.tt(0.22)
            th = np.sin(2.0 * np.pi * (56.0 + 30.0 * np.exp(-t / 0.02)) * t) * np.exp(-t / 0.055)
            D.place(buf, D.pan(th, 0.0), dt, gain=g)
        return buf
    if kind == "gasp":
        return D.pan(G.whoosh(0.32, r, peak=0.18, f_lo=500, f_hi=3000, width=0.7, tail=0.1, air=0.25), 0.0)
    return D.pan(G.whoosh(0.38, r, peak=0.12, f_lo=260, f_hi=1700, width=0.8, tail=0.12, air=0.12), 0.0)


def _render_world_ambience(world: str, n_samples: int, seed: int, G, D, np):
    """Build a seamless stereo ambience bed matching the 3D world."""
    sr = D.SR
    tile_sec = min(14.0, max(2.0, n_samples / float(sr)))
    r = D.rng(seed)
    tn = D.ns(tile_sec)
    if world == "harbor_dock":
        tile = G.water_bed(tile_sec, r, close=0.45, slosh_rate=0.4) * 0.45
        tile += G.breeze(tile_sec, D.rng(seed + 1), level=0.55, gust=0.2, bright=1150) * 0.45
        tile += D.pan(G.bird_chirps(tile_sec, D.rng(seed + 2), density=0.25, kind="sparrow"), 0.45) * 0.14
    elif world == "desert_rail":
        tile = G.breeze(tile_sec, r, level=0.95, gust=0.25, bright=1250) * 0.72
        tile += D.pan(G.flag_flutter(tile_sec, D.rng(seed + 1)), -0.35) * 0.12
    elif world == "forest_camp":
        tile = G.breeze(tile_sec, r, level=0.6, gust=0.16, bright=920) * 0.50
        tile += D.pan(G.crickets(tile_sec, D.rng(seed + 1), voices=3), 0.3) * 0.09
        tile += D.pan(G.bird_chirps(tile_sec, D.rng(seed + 2), density=0.22, kind="blackbird"), -0.45) * 0.10
    elif world == "city_rooftop":
        tile = G.breeze(tile_sec, r, level=0.9, gust=0.3, bright=1400) * 0.55
        tile += D.st(D.lp(D.colored(tn, D.rng(seed + 1), 1.6), 140.0, 2)) * 0.25
    elif world == "workshop_lab":
        tile = D.st(D.lp(D.colored(tn, r, 1.5), 290.0, 2)) * 0.35
        for sec in range(int(tile_sec)):
            ck = G.clink(D.rng(seed + 50 + sec), f0=3600.0, dur=0.04, bright=0.6) * 0.08
            D.place(tile, D.pan(ck, 0.35), sec + 0.1)
    else:  # town_street default
        tile = G.breeze(tile_sec, r, level=0.65, gust=0.18, bright=1050) * 0.55
        tile += D.pan(G.bird_chirps(tile_sec, D.rng(seed + 1), density=0.32, kind="sparrow"), -0.4) * 0.12
    return _loop_stereo_bed(tile, n_samples, D.ns(1.0), np)


def generate_story_audio(
    out_wav: Path,
    duration: float,
    story: dict,
    timing: dict,
    sr: int = 48000,
    music_mode: str = "soft",
    voice_wav: Path | None = None,
) -> None:
    """Render airy act-based music + dead-stop dropout + scene ambience + word-synced foley/SFX."""
    import numpy as np

    audio_lib = str(REPO_ROOT / "upstream-2d" / "templates" / "audio")
    if audio_lib not in sys.path:
        sys.path.insert(0, audio_lib)
    import dsp as D  # noqa: E402
    import instruments as I  # noqa: E402
    import sfx_gen as G  # noqa: E402

    sr = D.SR  # 48000 Hz
    n = D.ns(duration)
    lines = timing.get("lines") or []
    lines_map = {str(l.get("id", "")): l for l in lines}
    shots = story.get("shots") or []

    # Reference loudness from real voice.wav when available (fallback -16 LUFS)
    v_lufs = -16.0
    if voice_wav and Path(voice_wav).exists():
        try:
            vx, vsr = D.read_wav(str(voice_wav))
            if vsr == sr:
                vl = D.integrated(vx)
                if np.isfinite(vl):
                    v_lufs = float(vl)
            else:
                v_rms = float(np.sqrt(np.mean(vx * vx))) + 1e-8
                v_lufs = max(-30.0, min(-8.0, 20.0 * np.log10(v_rms) - 0.7))
        except Exception:
            v_lufs = -16.0

    # Determine shot spans + dead-stop dropout window before reveal
    shot_spans: list[tuple[float, float, dict]] = []
    for idx, s in enumerate(shots):
        ln = lines_map.get(str(s.get("lineId", "")))
        t0 = float(s.get("t0", ln["start"] if ln else (idx * duration / max(1, len(shots)))))
        if idx + 1 < len(shots):
            nln = lines_map.get(str(shots[idx + 1].get("lineId", "")))
            t1 = float(shots[idx + 1].get("t0", nln["start"] if nln else ((idx + 1) * duration / max(1, len(shots)))))
        else:
            t1 = duration
        shot_spans.append((max(0.0, t0), min(duration, max(t0 + 0.1, t1)), s))

    dropout_win: tuple[float, float] | None = None
    rp = timing.get("revealPause")
    if isinstance(rp, dict) and float(rp.get("end", 0)) > float(rp.get("start", 0)):
        ds = max(0.0, float(rp["start"]) - 0.08)
        de = min(duration, float(rp["end"]) + 0.06)
        if de - ds < 0.38:
            ds = max(0.0, de - 0.42)
        dropout_win = (ds, de)
    else:
        rid = _detect_reveal_line_id(lines, shots)
        if rid and rid in lines_map:
            rt = float(lines_map[rid]["start"])
            dropout_win = (max(0.0, rt - 0.44), max(0.0, rt - 0.02))

    music_bus = np.zeros((2, n), dtype=np.float64)
    amb_bus = np.zeros((2, n), dtype=np.float64)
    sfx_bus = np.zeros((2, n), dtype=np.float64)

    # ---------------- 1. Act-based airy music bed (NO 2.8kHz choke!) ----------------
    if music_mode != "none":
        progs = {
            "setup": [(53, [53, 57, 60, 64]), (50, [50, 53, 57, 60]), (46, [46, 50, 53, 57]), (48, [48, 52, 55, 57])],
            "tension": [(50, [50, 53, 57, 60]), (46, [46, 50, 53, 58]), (43, [43, 46, 50, 55]), (45, [45, 49, 52, 55])],
            "dropout": [(50, [50, 53, 57, 60])],
            "reveal": [(53, [53, 57, 60, 64]), (55, [55, 59, 62, 64]), (52, [52, 55, 59, 62]), (45, [45, 52, 57, 60])],
            "payoff": [(53, [53, 57, 60, 64]), (48, [48, 52, 55, 60]), (46, [46, 50, 53, 57]), (53, [53, 57, 60, 65])],
        }
        bar_len = 3.2
        n_bars = int(np.ceil(duration / bar_len))

        def _mood_at(t_sec: float) -> str:
            for a, b, s in shot_spans:
                if a <= t_sec < b:
                    mm = str(s.get("musicMood") or "")
                    if mm in progs:
                        return mm
                    lid = str(s.get("lineId", ""))
                    if lid == "esc2":
                        return "tension"
                    if lid == "wait":
                        return "dropout"
                    if lid in ("pivot", "analogy"):
                        return "reveal"
                    if lid == "end":
                        return "payoff"
                    return "setup"
            return "setup"

        for bi in range(n_bars):
            t0 = bi * bar_len
            act = _mood_at(t0 + 0.25)
            prog = progs.get(act, progs["setup"])
            bass_m, chord_ms = prog[bi % len(prog)]
            pad_dur = min(bar_len + 0.20, max(0.4, duration - t0))
            warm_hz = 1350.0 if act == "reveal" else 980.0 if act == "tension" else 1150.0
            pad_s = I.pad(
                [I.m2f(m) for m in chord_ms],
                pad_dur,
                vel=0.30 if act == "tension" else 0.34,
                r=D.rng(100 + bi),
                att=min(0.65, pad_dur * 0.35),
                rel=0.95,
                warm=warm_hz,
                detune=4.5,
            )
            D.place(music_bus, pad_s, t0, gain=0.40)

            step_dt = 0.40 if act == "tension" else 0.45
            arp_order = [0, 2, 1, 3, 2, 1, 0, 2]
            for step, ci in enumerate(arp_order):
                tn = t0 + step * step_dt
                if tn >= duration - 0.55 or tn >= t0 + bar_len - 0.05:
                    break
                note_m = bass_m if step == 0 else chord_ms[ci] + 12
                pl = I.pluck(
                    I.m2f(note_m),
                    vel=0.36 if step == 0 else (0.28 if act == "tension" else 0.22),
                    r=D.rng(500 + bi * 10 + step),
                    dur=1.0,
                    bright=0.45 if act != "tension" else 0.55,
                )
                D.place(music_bus, D.pan(pl, -0.24 if step % 2 == 0 else 0.24), tn, gain=0.26)
                if act == "reveal" and step in (0, 4):
                    mb = I.musicbox(I.m2f(chord_ms[ci] + 24), vel=0.32, r=D.rng(620 + bi * 10 + step), dur=1.2)
                    D.place(music_bus, D.pan(mb, 0.28 if step == 0 else -0.28), tn, gain=0.14)
                if act == "tension" and step in (0, 2, 4, 6):
                    br = I.brass(I.m2f(bass_m - 12 if bass_m >= 48 else bass_m), 0.22, 0.36, D.rng(660 + bi * 10 + step), kind="soft")
                    D.place(music_bus, D.pan(br, -0.08), tn, gain=0.18)
                if step in (2, 6):
                    bs = I.brush(vel=0.26 if act != "tension" else 0.38, r=D.rng(690 + bi * 10 + step), dur=0.22, swish=(step == 6))
                    D.place(music_bus, D.pan(bs, 0.14), tn, gain=0.18)

        # Crisp button hit right after final spoken word!
        if lines:
            end_t = min(duration - 0.18, float(lines[-1].get("end", duration - 0.3)) + 0.04)
            for m in (53, 57, 60, 65):
                st_b = I.brass(I.m2f(m), 0.18, 0.52, D.rng(900 + m), kind="stab", scoop=-12)
                D.place(music_bus, D.pan(st_b, (m - 58) / 14.0), end_t, gain=0.18)
            D.place(music_bus, D.pan(I.glock(I.m2f(77), vel=0.55, r=D.rng(920), dur=0.8), 0.2), end_t, gain=0.18)
            D.place(music_bus, D.pan(I.triangle(vel=0.35, r=D.rng(921), dur=0.9), 0.28), end_t, gain=0.12)

        # Warm hall reverb + gentle voice-pocket dip + airy 6.5 kHz rolloff
        hall = D.make_ir(1.15, 19, pre=0.015, hf=1.2)
        music_bus = music_bus * 0.80 + D.convolve_st(music_bus.mean(0), hall) * 0.28
        music_bus = D.peq(music_bus, 1800.0, -3.5, q=0.9)
        music_bus = D.lp(D.hp(music_bus, 55.0, 2), 6500.0, 2)

        # Normalize music to voice-relative level before ducking (-10.5 LU under voice)
        m_lufs = D.integrated(music_bus)
        if np.isfinite(m_lufs):
            music_bus *= D.dbg((v_lufs - 10.5) - m_lufs)

        # Word-timing look-ahead ducking (-3.5 dB while voice speaks, blooms in pauses!)
        duck = _build_word_duck_curve(n, sr, timing, -3.5, np, D)
        music_bus *= duck[None, :]

        # Hard 0.38-0.48s DEAD-STOP silence dropout right before wait/pivot reveal
        if dropout_win is not None:
            ds, de = dropout_win
            a, b = D.ns(ds), min(n, D.ns(de))
            if b > a + D.ns(0.15):
                fade_dn = min(D.ns(0.018), (b - a) // 4)
                fade_up = min(D.ns(0.06), (b - a) // 3)
                gate = np.ones(n, dtype=np.float64)
                gate[a: a + fade_dn] = np.linspace(1.0, 0.0, fade_dn)
                gate[a + fade_dn: b - fade_up] = 0.0
                gate[b - fade_up: b] = np.linspace(0.0, 1.0, fade_up)
                music_bus *= gate[None, :]

    # ---------------- 2. Scene-specific ambience beds ----------------
    spans_world: list[tuple[str, float, float]] = []
    default_world = str(story.get("world") or "town_street")
    for a, b, s in shot_spans:
        w = str(s.get("world") or default_world)
        if spans_world and spans_world[-1][0] == w:
            spans_world[-1] = (w, spans_world[-1][1], b)
        else:
            spans_world.append((w, a, b))
    if not spans_world:
        spans_world = [(default_world, 0.0, duration)]

    for wi, (w_name, a, b) in enumerate(spans_world):
        seg_n = max(1, D.ns(b - a))
        bed = _render_world_ambience(w_name, seg_n, 1400 + wi * 31, G, D, np)
        bed = D.fades(bed, 0.28, 0.35)
        D.place(amb_bus, bed, a, gain=1.0)
    amb_bus = D.lp(D.hp(amb_bus, 45.0, 2), 6200.0, 2)
    amb_lufs = D.integrated(amb_bus)
    if np.isfinite(amb_lufs):
        amb_bus *= D.dbg((v_lufs - 24.0) - amb_lufs)
    amb_duck = _build_word_duck_curve(n, sr, timing, -2.5, np, D)
    amb_bus *= amb_duck[None, :]
    if dropout_win is not None:
        ds, de = dropout_win
        a, b = D.ns(ds), min(n, D.ns(de))
        if b > a + D.ns(0.15):
            gate = np.ones(n, dtype=np.float64)
            f_n = min(D.ns(0.03), (b - a) // 4)
            gate[a: a + f_n] = np.linspace(1.0, 0.32, f_n)
            gate[a + f_n: b - f_n] = 0.32
            gate[b - f_n: b] = np.linspace(0.32, 1.0, f_n)
            amb_bus *= gate[None, :]

    # ---------------- 3. Word-synced foley/SFX cues (3-5 crisp hits / 10s) ----------------
    max_auto_cues = max(6, int(round(duration * 0.48)))
    placed_events: list[tuple[float, str]] = []

    def _can_place(t_ev: float, kind: str, min_gap: float = 0.30) -> bool:
        if t_ev < 0.0 or t_ev >= duration - 0.12:
            return False
        for pt, pk in placed_events:
            if abs(t_ev - pt) < min_gap and pk == kind:
                return False
        return True

    def _emit_sfx(t_ev: float, kind: str, gain_lu: float, seed: int) -> None:
        ev = D.st(_synth_sfx_event(kind, seed, G, I, D, np))
        cur = D.momentary_max(ev)
        if np.isfinite(cur) and cur > -70.0:
            ev *= D.dbg((v_lufs + gain_lu) - cur)
        D.place(sfx_bus, ev, t_ev, gain=1.0)
        placed_events.append((t_ev, kind))

    prev_world = default_world
    for idx, (t0, t1, s) in enumerate(shot_spans):
        lid = str(s.get("lineId", ""))
        ln = lines_map.get(lid)
        w = str(s.get("world") or prev_world)

        # Explicit Director v2 sfxCues take top priority
        for ci, sc in enumerate(s.get("sfxCues") or []):
            kind = str(sc.get("kind") or "pop")
            te = _resolve_word_time(ln, str(sc.get("atWord", "")), float(sc.get("atFrac", 0.2)), t0 + 0.1)
            if _can_place(te, kind, 0.22):
                _emit_sfx(te, kind, -7.5, 2000 + idx * 19 + ci)

        # Structural transition whooshes (world switch or whip_pan)
        cam = s.get("cam") or {}
        preset = cam if isinstance(cam, str) else str(cam.get("preset", ""))
        if (w != prev_world or preset == "whip_pan") and _can_place(max(0.0, t0 - 0.05), "whoosh", 0.8):
            _emit_sfx(max(0.0, t0 - 0.05), "whoosh", -11.0, 2400 + idx)

        # Reveal sparkle / glow
        cast_map = s.get("cast") or {}
        if any(a.get("glow") for a in cast_map.values()) and _can_place(t0 + 0.05, "reveal", 2.0):
            _emit_sfx(t0 + 0.05, "reveal", -9.5, 2600 + idx)

        # Prop effects on shot AND beats[]
        pa_sources = [(t0, s.get("propAnims") or {})]
        for bi, b in enumerate(s.get("beats") or []):
            bt = _resolve_word_time(ln, str(b.get("atWord", "")), float(b.get("atFrac", 0.5)), t0 + (t1 - t0) * 0.5)
            if b.get("propAnims"):
                pa_sources.append((bt, b["propAnims"]))
            if b.get("flash") and _can_place(max(0.0, bt - 0.04), "whoosh", 1.2):
                _emit_sfx(max(0.0, bt - 0.04), "whoosh", -10.5, 2700 + idx * 7 + bi)
        for pi, (pt, pa_map) in enumerate(pa_sources):
            for pk, pa in (pa_map or {}).items():
                eff = str((pa or {}).get("effect") or "")
                mapped = {"smash": "smash", "steam": "steam", "melt": "melt", "pop_in": "pop", "shake": "thud"}.get(eff)
                if mapped and _can_place(pt, mapped, 0.7):
                    _emit_sfx(pt, mapped, -6.5 if eff == "smash" else -10.5, 2800 + idx * 13 + pi)

        # Auto keyword-matched foley (fills gaps smoothly for legacy v1 stories too!)
        if ln and len(placed_events) < max_auto_cues:
            txt_words = ln.get("words") or []
            for wi, wd in enumerate(txt_words):
                tok = re.sub(r"[^a-z]", "", str(wd.get("w", "")).lower())
                if not tok:
                    continue
                for kws, skind in KEYWORD_SFX_MAP:
                    if tok in kws:
                        te = float(wd["t"])
                        if _can_place(te, skind, 1.8) and all(abs(te - pt) >= 1.4 for pt, _ in placed_events):
                            _emit_sfx(te, skind, -7.0 if skind in ("smash", "crack") else -11.0, 3200 + idx * 23 + wi)
                        break
        prev_world = w

    sfx_bus = D.lp(D.hp(sfx_bus, 45.0, 2), 8500.0, 2)

    mix = music_bus + amb_bus + sfx_bus
    t_arr = np.arange(n, dtype=np.float64) / sr
    fade = np.minimum(1.0, np.minimum(t_arr / 0.18, np.maximum(0.0, (duration - t_arr) / 0.35)))
    mix *= fade[None, :]
    mix = np.nan_to_num(mix, nan=0.0, posinf=0.0, neginf=0.0)
    tp = D.true_peak(mix)
    if np.isfinite(tp) and tp > -2.0:
        mix *= D.dbg(-2.0 - tp)
    D.write_wav(str(out_wav), mix, bits=24)
    print(
        f"Story audio rendered: {out_wav.name} ({duration:.2f}s, 48kHz stereo, "
        f"{len(placed_events)} SFX hits, music={music_mode}, dropout={dropout_win})",
        flush=True,
    )


def main() -> None:
    ap = argparse.ArgumentParser(description="Build a complete RicksClips3000-style Director v2 story Short")
    ap.add_argument("--episode", required=True, help="Folder name inside episodes/")
    ap.add_argument("--tts-engine", default="auto", choices=["auto", "gemini", "edge"], help="Narrator engine (auto prefers gemini-3.8-flash-tts when GEMINI_API_KEY is set)")
    ap.add_argument("--tts-voice", default="Algenib", help="Gemini TTS narrator voice (Algenib | Charon | Schedar)")
    ap.add_argument("--voice", default="en-US-ChristopherNeural", help="Fallback edge-tts voice")
    ap.add_argument("--rate", default="+0%", help="Fallback edge-tts storytelling rate (calm ~165-175 WPM)")
    ap.add_argument("--target", type=float, default=0.0, help="Target duration (0 = auto ~2.85 wps / ~170 WPM)")
    ap.add_argument("--cap-y", type=float, default=0.68, help="Safe-zone vertical position (legacy captions fallback)")
    ap.add_argument("--width", type=int, default=1080)
    ap.add_argument("--height", type=int, default=1920)
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--stills", nargs="*", type=float, default=None)
    ap.add_argument("--preview-caps", action="store_true", help="Include baked captions in --stills previews")
    ap.add_argument("--legacy-caps", action="store_true", help="Use legacy Pillow captions.py + overlay.mov re-encode")
    ap.add_argument("--no-multi-voice", action="store_true", help="Use single commanding narrator voice (recommended for storytelling)")
    ap.add_argument("--music", default="soft", choices=["soft", "none"], help="Background music mode (soft airy bed or none)")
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

    script_file = ep_dir / "script.json"
    story_file = ep_dir / "story.json"
    timing_file = ep_dir / "timing.json"
    voice_file = ep_dir / "voice.wav"
    meta_file = ep_dir / "out" / "voice_meta.json"

    script_data = json.loads(script_file.read_text(encoding="utf-8"))
    story = json.loads(story_file.read_text(encoding="utf-8"))
    lines_raw = script_data.get("lines") or []
    reveal_id = _detect_reveal_line_id(lines_raw, story.get("shots") or [])
    multi_voice = not args.no_multi_voice
    has_gemini_key = bool((os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or "").strip())
    want_engine = args.tts_engine
    use_gemini = (want_engine == "gemini") or (want_engine == "auto" and has_gemini_key)
    eff_engine = "gemini" if use_gemini else "edge"

    voice_sig = {
        "script_sha": hashlib.sha256(script_file.read_bytes()).hexdigest(),
        "tts_engine": eff_engine,
        "tts_voice": args.tts_voice if use_gemini else args.voice,
        "rate": args.rate,
        "target": args.target,
        "gap": 0.48,
        "story_mode": True,
        "multi_voice": multi_voice,
        "reveal_id": reveal_id,
        "trim_filter": "outer_only_v3",
    }
    cache_hit = False
    if voice_file.exists() and timing_file.exists() and meta_file.exists():
        try:
            cache_hit = json.loads(meta_file.read_text(encoding="utf-8")) == voice_sig
        except Exception:
            cache_hit = False

    if cache_hit:
        print(f"Reusing cached voice.wav and timing.json (engine={eff_engine})", flush=True)
    else:
        used_gemini = False
        if use_gemini:
            try:
                g_cmd = [
                    sys.executable, str(TOOLS_DIR / "tts_gemini.py"),
                    "--script", "script.json",
                    "--voice", args.tts_voice,
                ]
                if multi_voice:
                    g_cmd.append("--multi-speaker")
                run_step(g_cmd, cwd=ep_dir)
                used_gemini = True
            except Exception as exc:
                if want_engine == "gemini":
                    raise
                print(f"[build_story] Gemini TTS unavailable ({str(exc)[:160]}); falling back to edge-tts...", flush=True)

        if not used_gemini:
            tts_cmd = [
                sys.executable, str(TOOLS_DIR / "tts_free.py"),
                "--script", "script.json", "--voice", args.voice, "--rate", args.rate,
            ]
            if multi_voice:
                tts_cmd.append("--multi-voice")
            run_step(tts_cmd, cwd=ep_dir)

        raw_timing = json.loads((ep_dir / "timing_raw.json").read_text(encoding="utf-8"))
        raw_dur = float(raw_timing["duration"])
        total_words = sum(len(str(l.get("vo", "")).split()) for l in lines_raw)
        # Engaged documentary Shorts pace: ~165-178 WPM (2.75-2.96 wps) — NEVER rushed 227 WPM!
        raw_wpm = total_words / max(raw_dur, 0.1) * 60.0
        if args.target > 0:
            target = args.target
            fit_min, fit_max = 0.90, 1.15
        elif used_gemini:
            if 158.0 <= raw_wpm <= 186.0:
                target = raw_dur
            elif raw_wpm < 158.0:
                target = total_words / 2.75 + 0.45
            else:
                target = total_words / 2.95 + 0.45
            fit_min, fit_max = 0.92, 1.18
        else:
            desired_dur = total_words / 2.85 + 0.95
            target = min(70.0, max(20.0, desired_dur))
            fit_min, fit_max = 0.90, 1.08

        fit_cmd = [
            sys.executable, str(TOOLS_DIR / "fit.py"),
            "--target", f"{target:.2f}",
            "--min", f"{fit_min:.2f}",
            "--max", f"{fit_max:.2f}",
            "--gap", "0.48",
            "--story-mode",
            "--no-end-gap",
        ]
        if reveal_id:
            fit_cmd.extend(["--reveal-id", reveal_id])
        run_step(fit_cmd, cwd=ep_dir)

        meta_file.parent.mkdir(parents=True, exist_ok=True)
        voice_sig["tts_engine"] = "gemini" if used_gemini else "edge"
        meta_file.write_text(json.dumps(voice_sig, indent=2), encoding="utf-8")

    timing = json.loads(timing_file.read_text(encoding="utf-8"))
    dur = float(timing["duration"])
    print(f"Story duration: {dur:.2f}s (reveal_pause_before={reveal_id or 'auto'})", flush=True)

    env = os.environ.copy()
    if os.path.exists("/tmp/10_nvidia.json") and env.get("WEBGL_SWIFTSHADER") != "1":
        env["__EGL_VENDOR_LIBRARY_FILENAMES"] = "/tmp/10_nvidia.json"
    if os.path.exists("/usr/bin/google-chrome") and not env.get("CHROME"):
        env["CHROME"] = "/usr/bin/google-chrome"
    env["PAGE"] = "story.html"
    env["CAP_Y"] = str(args.cap_y)
    env["CAP_MODE"] = "phrase"

    rel_ep = f"../episodes/{args.episode}"
    if args.stills:
        env["XQ"] = f"&ep={args.episode}&cap=1" if (args.preview_caps and not args.legacy_caps) else f"&ep={args.episode}"
        w, h = min(540, args.width), min(960, args.height)
        run_step(
            ["node", "render.cjs", f"{rel_ep}/out/preview.mp4", str(w), str(h), str(args.fps), *[str(s) for s in args.stills]],
            cwd=ENGINE_DIR,
            env=env,
        )
        print("Preview stills saved in", ep_dir / "out")
        return

    use_baked_caps = not args.legacy_caps
    env["XQ"] = f"&ep={args.episode}&cap=1" if use_baked_caps else f"&ep={args.episode}"

    if not use_baked_caps:
        run_step([sys.executable, str(TOOLS_DIR / "captions.py")], cwd=ep_dir, env=env)

    # 3D story render via story.html (single pass with baked 2D canvas captions by default!)
    raw_mp4 = ep_dir / "out" / "raw_video.mp4"
    run_step(
        ["node", "render.cjs", f"{rel_ep}/out/raw_video.mp4", str(args.width), str(args.height), str(args.fps)],
        cwd=ENGINE_DIR,
        env=env,
    )

    # Act-based music + dead-stop dropout + scene ambience + word-synced foley/SFX bed
    music_wav = ep_dir / "out" / "story_bed.wav"
    generate_story_audio(music_wav, dur + 0.3, story, timing, music_mode=args.music, voice_wav=voice_file)

    # Warm broadcast VO chain for authoritative close-mic narration on phone speakers
    vo_chain = (
        "highpass=f=75,"
        "equalizer=f=170:t=q:w=0.9:g=2.4,"
        "equalizer=f=380:t=q:w=1.2:g=-1.8,"
        "equalizer=f=3200:t=q:w=1.0:g=2.0,"
        "acompressor=threshold=-20dB:ratio=2.8:attack=12:release=140:makeup=2.5dB,"
        "aresample=48000,pan=stereo|c0=c0|c1=c0"
    )
    if use_baked_caps:
        run_step(
            [
                "ffmpeg", "-v", "error", "-y",
                "-i", str(raw_mp4),
                "-i", str(voice_file),
                "-i", str(music_wav),
                "-filter_complex",
                f"[1:a]{vo_chain}[v];"
                "[2:a]aresample=48000[bg];"
                "[v][bg]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.2:LRA=9[a]",
                "-map", "0:v:0", "-map", "[a]",
                "-c:v", "copy",
                "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-shortest",
                str(final_mp4),
            ],
            cwd=ep_dir,
        )
    else:
        run_step(
            [
                "ffmpeg", "-v", "error", "-y",
                "-i", str(raw_mp4),
                "-i", str(ep_dir / "cap" / "overlay.mov"),
                "-i", str(voice_file),
                "-i", str(music_wav),
                "-filter_complex",
                "[0:v][1:v]overlay=0:0:shortest=1[v];"
                f"[2:a]{vo_chain}[vmix];"
                "[3:a]aresample=48000[bg];"
                "[vmix][bg]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.2:LRA=9[a]",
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
