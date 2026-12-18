"""Validate a RicksClips3000-style 3D Story episode (script.json, story.json, cards.json).

Usage:
    python tools/validate_story.py --episode <slug>
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
EPISODES_DIR = REPO_ROOT / "episodes"

VALID_WORLDS = {
    "town_street",
    "desert_rail",
    "harbor_dock",
    "forest_camp",
    "city_rooftop",
    "workshop_lab",
}
VALID_MOODS_LIGHT = {"day", "bright", "golden", "sunset", "night", "storm"}
VALID_CAM_PRESETS = {
    "establish_crane",
    "hero_low",
    "track_follow",
    "two_shot",
    "ots_actor",
    "ots_prop",
    "whip_pan",
    "dolly_zoom",
    "orbit_reveal",
    "wide_pullback",
    "dramatic_push",
    "action_tilt",
}
VALID_POSES = {
    "idle",
    "talk",
    "point",
    "shrug",
    "panic",
    "wave",
    "cheer",
    "laugh",
    "facepalm",
    "think",
    "lean_in",
    "nod",
    "shake_head",
    "cower",
    "hero",
    "salute",
    "carry",
    "type",
    "walk",
    "run",
    "sneak",
}
VALID_FACE_MOODS = {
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
    "blink",
    "blinkm",
}
VALID_MOVE_MODES = {"stay", "walk", "run", "sneak"}
VALID_PROPS = {
    "crate",
    "barrel",
    "gold_pile",
    "coin_stack",
    "sack",
    "trophy",
    "bomb_timer",
    "chest",
    "flask",
    "anvil",
    "rock_boulder",
    "signpost",
    "pedestal",
    "briefcase",
    "book",
    "lantern",
}


def main() -> None:
    ap = argparse.ArgumentParser(description="Validate a story episode folder")
    ap.add_argument("--episode", required=True)
    args = ap.parse_args()

    ep_dir = EPISODES_DIR / args.episode
    for req in ("script.json", "story.json"):
        if not (ep_dir / req).exists():
            raise SystemExit(f"Missing required file: {ep_dir / req}")

    script = json.loads((ep_dir / "script.json").read_text(encoding="utf-8"))
    title = str(script.get("title") or "").strip()
    if not title:
        raise SystemExit("script.json must include 'title'")
    if len(title) > 100:
        raise SystemExit(f"Title too long ({len(title)} chars, keep <= 100)")

    lines = script.get("lines") or []
    if len(lines) < 4:
        raise SystemExit("Story script.json must contain at least 4 lines")
    line_ids = {l["id"] for l in lines}
    total_words = sum(len(l["vo"].split()) for l in lines)
    est_sec = total_words / 3.6
    if est_sec > 120:
        raise SystemExit(f"Story has {total_words} words (~{est_sec:.1f}s), exceeding 120s limit")

    if (ep_dir / "cards.json").exists():
        cards = json.loads((ep_dir / "cards.json").read_text(encoding="utf-8"))
        for c in cards:
            for k in ("from", "to"):
                v = c.get(k)
                if isinstance(v, str) and v != "end" and v not in line_ids:
                    raise SystemExit(f"cards.json references unknown line id: {v}")

    st = json.loads((ep_dir / "story.json").read_text(encoding="utf-8"))
    if st.get("world") not in VALID_WORLDS:
        raise SystemExit(f"Invalid story world: {st.get('world')}")
    if st.get("mood", "day") not in VALID_MOODS_LIGHT:
        raise SystemExit(f"Invalid story mood: {st.get('mood')}")

    cast_ids = {c["id"] for c in st.get("cast", [])}
    if not cast_ids:
        raise SystemExit("story.json must define at least 1 actor in cast")

    prop_ids = set()
    for p in st.get("props", []):
        if p.get("kind", "crate") not in VALID_PROPS:
            raise SystemExit(f"Invalid prop kind: {p.get('kind')}")
        if p.get("world") and p["world"] not in VALID_WORLDS:
            raise SystemExit(f"Invalid prop world: {p.get('world')}")
        prop_ids.add(p["id"])

    shots = st.get("shots", [])
    if not shots:
        raise SystemExit("story.json must define at least 1 shot")

    worlds_used = {st["world"]}
    for i, s in enumerate(shots):
        if s.get("lineId") and s["lineId"] not in line_ids:
            raise SystemExit(f"Shot {i} unknown lineId: {s['lineId']}")
        if s.get("world"):
            if s["world"] not in VALID_WORLDS:
                raise SystemExit(f"Shot {i} invalid world: {s['world']}")
            worlds_used.add(s["world"])
        if s.get("mood") and s["mood"] not in VALID_MOODS_LIGHT:
            raise SystemExit(f"Shot {i} invalid mood: {s['mood']}")

        cam = s.get("cam", {})
        preset = cam if isinstance(cam, str) else cam.get("preset", "hero_low")
        if preset not in VALID_CAM_PRESETS:
            raise SystemExit(f"Shot {i} invalid cam preset: {preset}")
        if isinstance(cam, dict):
            for k in ("target", "toTarget"):
                if cam.get(k) and cam[k] not in cast_ids:
                    raise SystemExit(f"Shot {i} cam.{k} unknown actor: {cam[k]}")
            if cam.get("propTarget") and cam["propTarget"] not in prop_ids:
                raise SystemExit(f"Shot {i} cam.propTarget unknown prop: {cam['propTarget']}")

        for cid, a in (s.get("cast") or {}).items():
            if cid not in cast_ids:
                raise SystemExit(f"Shot {i} unknown actor in cast: {cid}")
            if a.get("pose") and a["pose"] not in VALID_POSES:
                raise SystemExit(f"Shot {i} actor {cid} invalid pose: {a['pose']}")
            if a.get("mood") and a["mood"] not in VALID_FACE_MOODS:
                raise SystemExit(f"Shot {i} actor {cid} invalid face mood: {a['mood']}")
            if a.get("moveMode") and a["moveMode"] not in VALID_MOVE_MODES:
                raise SystemExit(f"Shot {i} actor {cid} invalid moveMode: {a['moveMode']}")
            if a.get("moveTo"):
                mx, mz = a["moveTo"]
                if not (-5.5 <= mx <= 5.5 and -6.0 <= mz <= 6.0):
                    raise SystemExit(f"Shot {i} actor {cid} moveTo ({mx}, {mz}) out of safe stage bounds")

    print(
        f"OK STORY: {args.episode} | {len(lines)} lines | {total_words} words (~{est_sec:.1f}s) | "
        f"{len(cast_ids)} cast | {len(shots)} shots | worlds={sorted(worlds_used)}"
    )


if __name__ == "__main__":
    main()
