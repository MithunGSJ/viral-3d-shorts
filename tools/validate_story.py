"""Validate a RicksClips3000-style 3D Story episode (script.json, story.json, cards.json).

Backward-compatible with v1 stories (like `demo-ricks-lighthouse-bet`) and validates all
Director v2 optional fields (`beats[]`, `diagram`, `holdProp`, `sfxCues`, `musicMood`,
`line.speaker`/`voice`/`pitch`/`rate`).

Usage:
    python tools/validate_story.py --episode <slug>
"""

from __future__ import annotations

import argparse
import json
import re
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
    # Legacy 12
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
    # Director v2 (+5)
    "ecu_prop",
    "ecu_face",
    "low_dutch",
    "top_down",
    "diagram_board",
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
    # Legacy 16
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
    # Director v2 (+13)
    "ice_block",
    "paint_bucket",
    "paintbrush",
    "hammer",
    "teapot",
    "cup",
    "wallet",
    "scales",
    "clock",
    "chart_board",
    "robe_figure",
    "coal_pile",
    "wood_plank",
}
VALID_SPEAKERS = {"narrator", "hero", "doubter"}
VALID_MUSIC_MOODS = {"setup", "tension", "dropout", "reveal", "payoff"}
VALID_DIAGRAM_STYLES = {"cross_section", "compare", "bars", "arrows"}
VALID_SFX_KINDS = {
    "whoosh",
    "pop",
    "ding",
    "smash",
    "crack",
    "steam",
    "melt",
    "bubbles",
    "brush",
    "splash",
    "coins",
    "laugh",
    "thud",
    "heartbeat",
    "reveal",
    "hammer",
    "pour",
    "gasp",
}
VALID_PROP_EFFECTS = {"none", "bob", "spin", "shake", "pop_in", "melt", "steam", "smash", "slam"}
VALID_ACTIONS = {"none", "slam_onto", "paint_stroke", "pick_up", "drop"}
STOPWORDS = {
    "there", "their", "about", "which", "would", "could", "should", "where",
    "while", "after", "before", "under", "through", "between", "straight",
    "across", "other", "every", "never", "still", "first", "second", "third",
    "water", "black", "white", "light",
}


def _norm_tok(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", str(s or "").lower())


def _word_in_vo(target: str, vo: str) -> bool:
    tokens = [_norm_tok(t) for t in str(target or "").split() if _norm_tok(t)]
    if not tokens:
        return True
    vo_tokens = [_norm_tok(t) for t in str(vo or "").split() if _norm_tok(t)]
    if not vo_tokens:
        return False
    if len(tokens) > 1:
        for i in range(len(vo_tokens) - len(tokens) + 1):
            if vo_tokens[i: i + len(tokens)] == tokens:
                return True
        return False
    needle = tokens[0]
    if needle in vo_tokens:
        return True
    if len(needle) >= 3:
        return any(len(w) >= 3 and (w.startswith(needle) or needle.startswith(w)) for w in vo_tokens)
    return False


def _validate_cam(cam: dict | str, label: str, cast_ids: set[str], prop_ids: set[str]) -> None:
    preset = cam if isinstance(cam, str) else cam.get("preset", "hero_low")
    if preset not in VALID_CAM_PRESETS:
        raise SystemExit(f"{label} invalid cam preset: {preset}")
    if isinstance(cam, dict):
        for k in ("target", "toTarget"):
            if cam.get(k) and cam[k] not in cast_ids:
                raise SystemExit(f"{label} cam.{k} unknown actor: {cam[k]}")
        if cam.get("propTarget") and cam["propTarget"] not in prop_ids:
            raise SystemExit(f"{label} cam.propTarget unknown prop: {cam['propTarget']}")


def _validate_diagram(diag: object, label: str) -> None:
    if not isinstance(diag, dict):
        raise SystemExit(f"{label} diagram must be an object")
    if not str(diag.get("title") or "").strip():
        raise SystemExit(f"{label} diagram must include non-empty 'title'")
    style = diag.get("style", "cross_section")
    if style not in VALID_DIAGRAM_STYLES:
        raise SystemExit(f"{label} diagram invalid style: {style}")
    labels = diag.get("labels", [])
    if not isinstance(labels, list) or not all(isinstance(x, str) for x in labels):
        raise SystemExit(f"{label} diagram.labels must be a list of strings")


def _validate_cast_map(
    cast_map: dict,
    label: str,
    cast_ids: set[str],
    prop_ids: set[str],
    warnings: list[str],
) -> None:
    valid_refs = cast_ids | prop_ids
    for cid, a in (cast_map or {}).items():
        if cid not in cast_ids:
            raise SystemExit(f"{label} unknown actor in cast: {cid}")
        if not isinstance(a, dict):
            raise SystemExit(f"{label} actor {cid} entry must be an object")
        if a.get("pose") and a["pose"] not in VALID_POSES:
            raise SystemExit(f"{label} actor {cid} invalid pose: {a['pose']}")
        if a.get("mood") and a["mood"] not in VALID_FACE_MOODS:
            raise SystemExit(f"{label} actor {cid} invalid face mood: {a['mood']}")
        if a.get("moveMode") and a["moveMode"] not in VALID_MOVE_MODES:
            raise SystemExit(f"{label} actor {cid} invalid moveMode: {a['moveMode']}")
        if a.get("holdProp") and a["holdProp"] != "none" and a["holdProp"] not in VALID_PROPS:
            raise SystemExit(f"{label} actor {cid} invalid holdProp: {a['holdProp']}")
        if a.get("action") and a["action"] not in VALID_ACTIONS:
            raise SystemExit(f"{label} actor {cid} invalid action: {a['action']}")
        for rk in ("faceAt", "pointAt"):
            rv = a.get(rk)
            if rv and rv not in valid_refs:
                warnings.append(f"{label} actor {cid} {rk} unknown ref: {rv}")
        act = a.get("action")
        at = a.get("actionTarget") or a.get("targetProp")
        if act and act != "none":
            if at and at not in prop_ids:
                warnings.append(f"{label} actor {cid} actionTarget unknown prop: {at}")
            elif not at and not (a.get("faceAt") in prop_ids or a.get("pointAt") in prop_ids):
                warnings.append(f"{label} actor {cid} action '{act}' missing actionTarget")
        if a.get("moveTo"):
            mx, mz = a["moveTo"]
            if not (-5.5 <= mx <= 5.5 and -6.0 <= mz <= 6.0):
                raise SystemExit(f"{label} actor {cid} moveTo ({mx}, {mz}) out of safe stage bounds")


def _validate_prop_anims(prop_anims: object, label: str, prop_ids: set[str]) -> None:
    if prop_anims is None:
        return
    if not isinstance(prop_anims, dict):
        raise SystemExit(f"{label} propAnims must be an object")
    for pid, pa in prop_anims.items():
        if pid not in prop_ids:
            raise SystemExit(f"{label} propAnims unknown prop: {pid}")
        if isinstance(pa, dict) and pa.get("effect") and pa["effect"] not in VALID_PROP_EFFECTS:
            raise SystemExit(f"{label} propAnims.{pid} invalid effect: {pa['effect']}")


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
    line_vo_map = {l["id"]: str(l.get("vo") or "") for l in lines}
    warnings: list[str] = []
    for li, ln in enumerate(lines):
        if ln.get("speaker") and ln["speaker"] not in VALID_SPEAKERS:
            raise SystemExit(f"Line {li} ({ln['id']}) invalid speaker: {ln['speaker']}")
        for fk in ("voice", "pitch", "rate"):
            if fk in ln and not isinstance(ln[fk], str):
                raise SystemExit(f"Line {li} ({ln['id']}) '{fk}' must be a string")
        toks = [w for w in re.findall(r"[a-z]+", ln.get("vo", "").lower()) if len(w) >= 6 and w not in STOPWORDS]
        seen_toks: set[str] = set()
        for tok in toks:
            if tok in seen_toks:
                warnings.append(f"Line '{ln['id']}' repeats word '{tok}'")
            seen_toks.add(tok)

    total_words = sum(len(l["vo"].split()) for l in lines)
    est_sec = total_words / 3.5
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

    cast_ids: set[str] = set()
    for c in st.get("cast", []):
        cid = c["id"]
        cast_ids.add(cid)
        hp = c.get("holdProp")
        if hp and hp != "none" and hp not in VALID_PROPS:
            raise SystemExit(f"Cast actor {cid} invalid holdProp: {hp}")
    if not cast_ids:
        raise SystemExit("story.json must define at least 1 actor in cast")

    prop_ids: set[str] = set()
    prop_map: dict[str, dict] = {}
    for p in st.get("props", []):
        if p.get("kind", "crate") not in VALID_PROPS:
            raise SystemExit(f"Invalid prop kind: {p.get('kind')}")
        if p.get("world") and p["world"] not in VALID_WORLDS:
            raise SystemExit(f"Invalid prop world: {p.get('world')}")
        if p.get("onProp") and p["onProp"] == p["id"]:
            raise SystemExit(f"Prop {p['id']} cannot stack onProp itself")
        prop_ids.add(p["id"])
        prop_map[p["id"]] = p
    for pid, p in prop_map.items():
        par = p.get("onProp")
        if par:
            if par not in prop_map:
                warnings.append(f"Prop {pid} onProp unknown parent: {par}")
            elif p.get("world") and prop_map[par].get("world") and p["world"] != prop_map[par]["world"]:
                warnings.append(f"Prop {pid} ({p['world']}) onProp {par} ({prop_map[par]['world']}) world mismatch")

    shots = st.get("shots", [])
    if not shots:
        raise SystemExit("story.json must define at least 1 shot")

    worlds_used = {st["world"]}
    total_beats = 0
    total_sfx = 0
    for i, s in enumerate(shots):
        lbl = f"Shot {i}"
        if s.get("lineId") and s["lineId"] not in line_ids:
            raise SystemExit(f"{lbl} unknown lineId: {s['lineId']}")
        if s.get("world"):
            if s["world"] not in VALID_WORLDS:
                raise SystemExit(f"{lbl} invalid world: {s['world']}")
            worlds_used.add(s["world"])
        if s.get("mood") and s["mood"] not in VALID_MOODS_LIGHT:
            raise SystemExit(f"{lbl} invalid mood: {s['mood']}")
        if s.get("musicMood") and s["musicMood"] not in VALID_MUSIC_MOODS:
            raise SystemExit(f"{lbl} invalid musicMood: {s['musicMood']}")

        _validate_cam(s.get("cam", {}), lbl, cast_ids, prop_ids)
        _validate_cast_map(s.get("cast") or {}, lbl, cast_ids, prop_ids, warnings)
        _validate_prop_anims(s.get("propAnims"), lbl, prop_ids)
        shot_vo = line_vo_map.get(s.get("lineId") or "", "")
        shot_cam = s.get("cam") if isinstance(s.get("cam"), dict) else {}
        shot_world = s.get("world") or st.get("world")
        if shot_cam.get("propTarget") and prop_map.get(shot_cam["propTarget"], {}).get("world"):
            pw = prop_map[shot_cam["propTarget"]]["world"]
            if shot_world and pw != shot_world:
                warnings.append(f"{lbl} cam.propTarget '{shot_cam['propTarget']}' is in world '{pw}' != '{shot_world}'")

        if s.get("diagram") is not None:
            _validate_diagram(s["diagram"], lbl)

        for ci, cue in enumerate(s.get("sfxCues") or []):
            if not isinstance(cue, dict):
                raise SystemExit(f"{lbl} sfxCues[{ci}] must be an object")
            if "atFrac" in cue and cue["atFrac"] is not None:
                af = float(cue["atFrac"])
                if not (0.0 <= af <= 1.0):
                    raise SystemExit(f"{lbl} sfxCues[{ci}].atFrac {af} out of [0,1]")
            if cue.get("kind") and cue["kind"] not in VALID_SFX_KINDS:
                raise SystemExit(f"{lbl} sfxCues[{ci}] invalid kind: {cue['kind']}")
            total_sfx += 1

        for bi, beat in enumerate(s.get("beats") or []):
            bl = f"{lbl} beat[{bi}]"
            if not isinstance(beat, dict):
                raise SystemExit(f"{bl} must be an object")
            if "atFrac" in beat and beat["atFrac"] is not None:
                af = float(beat["atFrac"])
                if not (0.0 <= af <= 1.0):
                    raise SystemExit(f"{bl}.atFrac {af} out of [0,1]")
            if beat.get("atWord") and shot_vo and not _word_in_vo(str(beat["atWord"]), shot_vo):
                warnings.append(f"{bl}.atWord '{beat['atWord']}' not found in line '{s.get('lineId')}' vo")
            if beat.get("cam") is not None:
                _validate_cam(beat["cam"], bl, cast_ids, prop_ids)
                if isinstance(beat["cam"], dict) and beat["cam"].get("propTarget"):
                    pw = prop_map.get(beat["cam"]["propTarget"], {}).get("world")
                    if shot_world and pw and pw != shot_world:
                        warnings.append(f"{bl} cam.propTarget '{beat['cam']['propTarget']}' is in world '{pw}' != '{shot_world}'")
            if beat.get("cast") is not None:
                _validate_cast_map(beat["cast"], bl, cast_ids, prop_ids, warnings)
            if beat.get("propAnims") is not None:
                _validate_prop_anims(beat["propAnims"], bl, prop_ids)
            if beat.get("diagram") is not None:
                _validate_diagram(beat["diagram"], bl)
            if "shake" in beat and beat["shake"] is not None:
                sh = float(beat["shake"])
                if not (0.0 <= sh <= 1.5):
                    raise SystemExit(f"{bl}.shake {sh} out of [0,1.5]")
            total_beats += 1

    for w in warnings:
        print(f"WARN: {w}")
    print(
        f"OK STORY: {args.episode} | {len(lines)} lines | {total_words} words (~{est_sec:.1f}s) | "
        f"{len(cast_ids)} cast | {len(prop_ids)} props | {len(shots)} shots | "
        f"{total_beats} beats | {total_sfx} sfx | worlds={sorted(worlds_used)}"
    )


if __name__ == "__main__":
    main()
