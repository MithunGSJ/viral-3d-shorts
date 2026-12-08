"""Validate an episode folder (script.json, cards.json, storyboard.json) before rendering.

Usage:
    python tools/validate_episode.py --episode <slug>
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
EPISODES_DIR = REPO_ROOT / "episodes"

VALID_SETS = {"office", "home", "outdoor"}
VALID_LOOKS = {"cinematic", "bright", "dusk", "outdoor"}
VALID_PRESETS = {
    "establish",
    "hero_push",
    "reaction",
    "two_shot",
    "ots_screen",
    "ots_board",
    "whip_pan",
    "dolly_zoom",
    "wide_outro",
}
VALID_POSES = {
    "idle",
    "talk",
    "point",
    "shrug",
    "panic",
    "wave",
    "laugh",
    "type",
    "facepalm",
    "walk",
    "run",
}
VALID_MOODS = {
    "calm",
    "talk",
    "wide",
    "shout",
    "listen",
    "serious",
    "serioust",
    "laugh",
    "smug",
    "smugt",
    "flat",
    "pale",
    "palet",
    "squint",
    "grin",
}


def main() -> None:
    ap = argparse.ArgumentParser(description="Validate episode JSON files")
    ap.add_argument("--episode", required=True)
    args = ap.parse_args()

    ep_dir = EPISODES_DIR / args.episode
    for req in ("script.json", "storyboard.json"):
        if not (ep_dir / req).exists():
            raise SystemExit(f"Missing required file: {ep_dir / req}")

    script = json.loads((ep_dir / "script.json").read_text(encoding="utf-8"))
    title = str(script.get("title") or script.get("topic") or "").strip()
    if not title:
        raise SystemExit("script.json must include a 'title' or 'topic'")
    if len(title) > 100:
        raise SystemExit(f"Video title is {len(title)} chars (keep <= 100 chars for Shorts/Drive)")
    lines = script.get("lines") or []
    if len(lines) < 2:
        raise SystemExit("script.json must contain at least 2 lines")
    line_ids = {l["id"] for l in lines}
    total_words = sum(len(l["vo"].split()) for l in lines)
    est_sec = total_words / 3.4
    if est_sec > 125:
        raise SystemExit(
            f"Script has {total_words} words (~{est_sec:.1f}s), which exceeds the 120s limit"
        )

    if (ep_dir / "cards.json").exists():
        cards = json.loads((ep_dir / "cards.json").read_text(encoding="utf-8"))
        for c in cards:
            for key in ("from", "to"):
                v = c.get(key)
                if isinstance(v, str) and v != "end" and v not in line_ids:
                    raise SystemExit(f"cards.json references unknown line id: {v}")

    sb = json.loads((ep_dir / "storyboard.json").read_text(encoding="utf-8"))
    if sb.get("set", "office") not in VALID_SETS:
        raise SystemExit(f"Invalid set: {sb.get('set')}")
    if sb.get("look", "cinematic") not in VALID_LOOKS:
        raise SystemExit(f"Invalid look: {sb.get('look')}")

    cast_ids = {c["id"] for c in sb.get("cast", [])}
    if not cast_ids:
        raise SystemExit("storyboard.json must define at least 1 character in cast")

    shots = sb.get("shots", [])
    if not shots:
        raise SystemExit("storyboard.json must define at least 1 shot")

    for i, s in enumerate(shots):
        if "lineId" in s and s["lineId"] not in line_ids:
            raise SystemExit(f"Shot {i} references unknown lineId: {s['lineId']}")
        cam = s.get("cam", "hero_push")
        if isinstance(cam, str) and cam not in VALID_PRESETS:
            raise SystemExit(f"Shot {i} has invalid cam preset: {cam}")
        if isinstance(cam, dict):
            preset = cam.get("preset", "hero_push")
            if "fromPos" not in cam and preset not in VALID_PRESETS:
                raise SystemExit(f"Shot {i} has invalid cam preset: {preset}")
            for ref_key in ("target", "toTarget"):
                if ref_key in cam and cam[ref_key] not in cast_ids:
                    raise SystemExit(f"Shot {i} cam.{ref_key} unknown actor: {cam[ref_key]}")
        for cid, st in s.get("cast", {}).items():
            if cid not in cast_ids:
                raise SystemExit(f"Shot {i} references unknown actor: {cid}")
            if "pose" in st and st["pose"] not in VALID_POSES:
                raise SystemExit(f"Shot {i} actor {cid} invalid pose: {st['pose']}")
            if "mood" in st and st["mood"] not in VALID_MOODS:
                raise SystemExit(f"Shot {i} actor {cid} invalid mood: {st['mood']}")

    print(
        f"OK: {args.episode} | {len(lines)} lines | {total_words} words (~{est_sec:.1f}s) | {len(cast_ids)} cast | {len(shots)} shots"
    )


if __name__ == "__main__":
    main()
