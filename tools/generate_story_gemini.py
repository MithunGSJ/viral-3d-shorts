"""Generate RicksClips3000-style world-building 3D story Shorts via Google Gemini API.

Uses gemini-helium by default (with sticky fallback rotation to gemini-4-helium /
gemini-3.8-flash on 503/404 spikes, zero custom temperature, strict schema compatibility).

Usage:
    python tools/generate_story_gemini.py --count 1 [--topic "..."] [--world auto] --manifest /tmp/story_manifest.json
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

TOOLS_DIR = Path(__file__).resolve().parent
REPO_ROOT = TOOLS_DIR.parent
EPISODES_DIR = REPO_ROOT / "episodes"
VALIDATE_SCRIPT = TOOLS_DIR / "validate_story.py"

sys.path.insert(0, str(TOOLS_DIR))
import generate_batch_gemini as gbg  # noqa: E402

VALID_WORLDS = ("town_street", "desert_rail", "harbor_dock", "forest_camp", "city_rooftop", "workshop_lab")
VALID_LIGHT_MOODS = ("day", "bright", "golden", "sunset", "night", "storm")
VALID_CAM_PRESETS = (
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
)
VALID_POSES = (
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
)
VALID_FACE_MOODS = (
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
)
VALID_PROPS = (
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
)
VALID_PATTERNS = ("vest", "stripes", "hstripes", "pinstripe", "plaid", "dots", "zigzag")
VALID_DETAILS = (
    "hoodie",
    "polo",
    "tie",
    "bow",
    "vestBtn",
    "hanky",
    "buttons",
    "pocket",
    "strings",
    "zip",
    "belt",
    "collar",
)
VALID_HATS = ("cap", "nonla", "boonie", "beret", "pith")


# ---------- Strict Pydantic Schemas (no Optional/default fields) ----------
class StoryLine(BaseModel):
    id: str = Field(description="Short snake_case id e.g. hook, set, esc1, mock, esc2, wait, pivot, analogy, twist, end")
    vo: str = Field(description="Fast punchy spoken English sentence(s)")


class StoryCard(BaseModel):
    text: str = Field(description="Short ALL CAPS location/time/stat stamp <= 26 chars e.g. 1894 · KANSAS or 2 HOURS LATER")
    from_line: str
    to_line: str
    color: str = Field(description="High-contrast #RRGGBB hex like #facc15, #38bdf8, #ef4444")


class StoryCastMember(BaseModel):
    id: str = Field(description="hero, doubter, or crowd1")
    jacket: str
    jacket2: str
    pattern_kind: Literal["none", "vest", "stripes", "hstripes", "pinstripe", "plaid", "dots", "zigzag"]
    pattern_color: str
    details: list[Literal["hoodie", "polo", "tie", "bow", "vestBtn", "hanky", "buttons", "pocket", "strings", "zip", "belt", "collar"]]
    hat: Literal["none", "cap", "nonla", "boonie", "beret", "pith"]
    hat_col: str
    cap_back: bool
    moust: bool
    glasses: bool
    tie_col: str
    hanky_col: str
    collar_col: str
    logo_col: str
    start_x: float
    start_z: float


class StoryPropSpec(BaseModel):
    id: str
    kind: Literal["crate", "barrel", "gold_pile", "coin_stack", "sack", "trophy", "bomb_timer", "chest", "flask", "anvil", "rock_boulder", "signpost", "pedestal", "briefcase", "book", "lantern"]
    world: Literal["town_street", "desert_rail", "harbor_dock", "forest_camp", "city_rooftop", "workshop_lab"]
    color: str
    x: float
    z: float
    scale: float


class ShotActorAction(BaseModel):
    actor_id: str
    pose: Literal["idle", "talk", "point", "shrug", "panic", "wave", "cheer", "laugh", "facepalm", "think", "lean_in", "nod", "shake_head", "cower", "hero", "salute", "carry", "type"]
    mood: Literal["calm", "talk", "wide", "shout", "listen", "serious", "serioust", "laugh", "smug", "smugt", "flat", "pale", "palet", "squint", "grin"]
    move_mode: Literal["stay", "walk", "run", "sneak"]
    move_to_x: float
    move_to_z: float
    face_at: str = Field(description="Actor id or prop id to face, or empty string")
    point_at: str = Field(description="Actor id or prop id to point at, or empty string")
    lip_sync: bool
    bubble: Literal["none", "!", "?", "*", "i"]
    hop: bool
    glow: bool


class StoryShot(BaseModel):
    line_id: str
    world: Literal["town_street", "desert_rail", "harbor_dock", "forest_camp", "city_rooftop", "workshop_lab"]
    lighting: Literal["day", "bright", "golden", "sunset", "night", "storm"]
    cam_preset: Literal["establish_crane", "hero_low", "track_follow", "two_shot", "ots_actor", "ots_prop", "whip_pan", "dolly_zoom", "orbit_reveal", "wide_pullback", "dramatic_push", "action_tilt"]
    cam_target: str
    cam_to_target: str
    cam_prop_target: str
    prop_effect_id: str
    prop_effect: Literal["none", "bob", "spin", "shake", "pop_in", "melt", "steam", "smash"]
    prop_color_to: str = Field(description="Optional #RRGGBB hex to animate prop color to, or empty string")
    show_train: bool
    actor_actions: list[ShotActorAction]


class StoryEpisodeBundle(BaseModel):
    title: str = Field(description="Punchy story hook title <= 90 chars, NO #Shorts hashtag")
    description: str = Field(description="Short engaging story blurb + #Shorts #Storytelling #3DAnimation hashtags")
    premise: str
    slug_hint: str = Field(description="3-5 lowercase hyphenated words")
    primary_world: Literal["town_street", "desert_rail", "harbor_dock", "forest_camp", "city_rooftop", "workshop_lab"]
    opening_mood: Literal["day", "bright", "golden", "sunset", "night", "storm"]
    lines: list[StoryLine] = Field(description="9-11 snappy spoken storytelling lines")
    cards: list[StoryCard] = Field(description="2-4 brief time/place stamps e.g. '1894 · KANSAS', '2 HOURS LATER'")
    cast: list[StoryCastMember] = Field(description="3 vivid characters with distinct outfits")
    props: list[StoryPropSpec] = Field(description="1-3 physical story props")
    shots: list[StoryShot] = Field(description="One shot matching every line_id in order")


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(v)))


def build_story_files(bundle: StoryEpisodeBundle) -> tuple[dict, list[dict], dict]:
    clean_lines: list[dict] = []
    seen_ids: set[str] = set()
    total_words = 0
    for i, ln in enumerate(bundle.lines):
        lid = re.sub(r"[^a-z0-9_]", "", (ln.id or f"line_{i}").lower()) or f"line_{i}"
        if lid in seen_ids:
            lid = f"{lid}_{i}"
        seen_ids.add(lid)
        vo = re.sub(r"\s+", " ", (ln.vo or "").strip())
        if not vo:
            continue
        wc = len(vo.split())
        if total_words + wc > 300 and len(clean_lines) >= 6:
            break
        clean_lines.append({"id": lid, "vo": vo})
        total_words += wc

    if len(clean_lines) < 4:
        raise ValueError("Story script has fewer than 4 lines")
    valid_ids = [l["id"] for l in clean_lines]
    valid_set = set(valid_ids)

    desc = (bundle.description or bundle.premise).strip()
    if "#Shorts" not in desc:
        desc += "\n\n#Shorts #Storytelling #3DAnimation"

    script_obj = {
        "title": gbg.truncate_title(bundle.title, 90),
        "description": desc,
        "category": "RicksClips3000 Story",
        "topic": gbg.truncate_title(bundle.premise, 95),
        "lines": clean_lines,
    }

    cards_obj: list[dict] = []
    for c in bundle.cards[:4]:
        txt = re.sub(r"\s+", " ", (c.text or "").strip().upper())[:28]
        if not txt:
            continue
        cards_obj.append(
            {
                "text": txt,
                "from": c.from_line if c.from_line in valid_set else valid_ids[0],
                "to": c.to_line if (c.to_line == "end" or c.to_line in valid_set) else (
                    valid_ids[min(len(valid_ids) - 1, valid_ids.index(c.from_line) + 1)]
                    if c.from_line in valid_set
                    else valid_ids[1]
                ),
                "y": 0.13,
                "size": 74 if len(txt) <= 20 else 64,
                "color": gbg.normalize_hex(c.color, "#facc15"),
            }
        )

    default_coords = [(-1.2, 0.2), (1.3, 0.1), (2.7, -1.2)]
    cast_out: list[dict] = []
    cast_ids: list[str] = []
    for i, m in enumerate(bundle.cast[:3]):
        cid = re.sub(r"[^a-z0-9_]", "", (m.id or f"actor{i}").lower()) or f"actor{i}"
        if cid in cast_ids:
            cid = f"{cid}_{i}"
        cast_ids.append(cid)
        dx, dz = default_coords[i % len(default_coords)]
        cd: dict = {
            "id": cid,
            "jacket": gbg.normalize_hex(m.jacket, "#e05a2b"),
            "jacket2": gbg.normalize_hex(m.jacket2, "#9c3918"),
            "details": [d for d in m.details if d in VALID_DETAILS] or ["buttons"],
            "x": round(clamp(m.start_x, -4.0, 4.0) if abs(m.start_x) > 0.01 else dx, 2),
            "z": round(clamp(m.start_z, -3.5, 3.5) if abs(m.start_z) > 0.01 else dz, 2),
            "ry": 0.25 if i == 0 else -0.28,
        }
        if m.pattern_kind in VALID_PATTERNS:
            cd["pattern"] = [m.pattern_kind, gbg.normalize_hex(m.pattern_color, "#1e293b")]
        if m.hat in VALID_HATS:
            cd["hat"] = m.hat
            cd["hatCol"] = gbg.normalize_hex(m.hat_col, "#1e293b")
            if m.cap_back:
                cd["capBack"] = True
        if m.moust:
            cd["moust"] = True
        if m.glasses:
            cd["glasses"] = True
        if m.tie_col.strip():
            cd["tieCol"] = gbg.normalize_hex(m.tie_col, "#facc15")
        if m.hanky_col.strip():
            cd["hankyCol"] = gbg.normalize_hex(m.hanky_col, "#38bdf8")
        if m.collar_col.strip():
            cd["collarCol"] = gbg.normalize_hex(m.collar_col, "#ffffff")
        if m.logo_col.strip():
            cd["logoCol"] = gbg.normalize_hex(m.logo_col, "#facc15")
        cast_out.append(cd)

    if not cast_ids:
        raise ValueError("Story cast is empty")
    primary_id = cast_ids[0]
    secondary_id = cast_ids[1] if len(cast_ids) > 1 else primary_id

    primary_world = bundle.primary_world if bundle.primary_world in VALID_WORLDS else "town_street"
    opening_mood = bundle.opening_mood if bundle.opening_mood in VALID_LIGHT_MOODS else "day"

    props_out: list[dict] = []
    prop_ids: set[str] = set()
    for i, p in enumerate(bundle.props[:3]):
        pid = re.sub(r"[^a-z0-9_]", "", (p.id or f"prop{i}").lower()) or f"prop{i}"
        if pid in prop_ids:
            pid = f"{pid}_{i}"
        prop_ids.add(pid)
        props_out.append(
            {
                "id": pid,
                "kind": p.kind if p.kind in VALID_PROPS else "crate",
                "world": p.world if p.world in VALID_WORLDS else primary_world,
                "color": gbg.normalize_hex(p.color, "#d98a38"),
                "x": round(clamp(p.x, -4.2, 4.2), 2),
                "z": round(clamp(p.z, -4.5, 2.2), 2),
                "scale": round(clamp(p.scale, 0.6, 1.8), 2),
            }
        )

    shots_by_line = {s.line_id: s for s in bundle.shots if s.line_id in valid_set}
    shots_out: list[dict] = []
    for li, ln in enumerate(clean_lines):
        lid = ln["id"]
        rs = shots_by_line.get(lid) or (bundle.shots[li] if li < len(bundle.shots) else None)
        w = rs.world if (rs and rs.world in VALID_WORLDS) else primary_world
        m = rs.lighting if (rs and rs.lighting in VALID_LIGHT_MOODS) else opening_mood
        preset = rs.cam_preset if (rs and rs.cam_preset in VALID_CAM_PRESETS) else (
            "establish_crane" if li == 0 else "wide_pullback" if li == len(clean_lines) - 1 else "hero_low"
        )
        tgt = rs.cam_target if (rs and rs.cam_target in cast_ids) else primary_id
        cam: dict = {"preset": preset, "target": tgt}
        if rs and rs.cam_to_target in cast_ids:
            cam["toTarget"] = rs.cam_to_target
        elif preset in ("establish_crane", "two_shot", "whip_pan", "wide_pullback", "action_tilt"):
            cam["toTarget"] = secondary_id if tgt == primary_id else primary_id
        if rs and rs.cam_prop_target in prop_ids:
            cam["propTarget"] = rs.cam_prop_target

        actor_map: dict[str, dict] = {}
        raw_acts = {a.actor_id: a for a in (rs.actor_actions if rs else []) if a.actor_id in cast_ids}
        for ci, cid in enumerate(cast_ids):
            ac = raw_acts.get(cid)
            ad: dict = {
                "pose": ac.pose if (ac and ac.pose in VALID_POSES) else ("talk" if cid == tgt else "idle"),
                "mood": ac.mood if (ac and ac.mood in VALID_FACE_MOODS) else ("serious" if cid == tgt else "listen"),
            }
            if ac and ac.move_mode in ("walk", "run", "sneak"):
                ad["moveMode"] = ac.move_mode
                ad["moveTo"] = [round(clamp(ac.move_to_x, -4.6, 4.6), 2), round(clamp(ac.move_to_z, -4.5, 4.2), 2)]
            if ac and (ac.face_at in cast_ids or ac.face_at in prop_ids):
                ad["faceAt"] = ac.face_at
            if ac and (ac.point_at in cast_ids or ac.point_at in prop_ids):
                ad["pointAt"] = ac.point_at
            if ac and (ac.lip_sync or ad["pose"] == "talk"):
                ad["lipSyncLine"] = lid
            if ac and ac.bubble in ("!", "?", "*", "i"):
                ad["bubble"] = ac.bubble
            if ac and ac.hop:
                ad["hop"] = True
            if ac and ac.glow:
                ad["glow"] = True
            actor_map[cid] = ad

        so: dict = {"lineId": lid, "world": w, "mood": m, "cam": cam, "cast": actor_map}
        if rs and rs.prop_effect_id in prop_ids and (rs.prop_effect != "none" or rs.prop_color_to.strip()):
            pa: dict = {}
            if rs.prop_effect != "none":
                pa["effect"] = rs.prop_effect
            if rs.prop_color_to.strip():
                pa["colorTo"] = gbg.normalize_hex(rs.prop_color_to, "#1e293b")
            so["propAnims"] = {rs.prop_effect_id: pa}
        if w == "desert_rail":
            if rs and rs.show_train:
                so["train"] = {"x0": -34 + li * 4, "x1": 16 + li * 4, "visible": True}
            else:
                so["train"] = {"visible": False}
        shots_out.append(so)

    story_obj = {
        "world": primary_world,
        "mood": opening_mood,
        "cast": cast_out,
        "props": props_out,
        "shots": shots_out,
    }
    return script_obj, cards_obj, story_obj


def generate_story(
    client,
    types_mod,
    model: str,
    topic: str,
    mode: str,
    preferred_world: str,
    used_slugs: set[str],
    date_prefix: str,
    pace_sec: float,
    idx: int,
) -> dict:
    world_rule = (
        f"Set primary_world='{preferred_world}' and use lighting shifts across acts (e.g. day -> golden -> night)."
        if preferred_world in VALID_WORLDS
        else "Pick the BEST matching world(s) from town_street, desert_rail, harbor_dock, forest_camp, city_rooftop, workshop_lab — and consider switching worlds between Act 1 and Act 2 for cinematic world-building!"
    )
    mode_desc = {
        "history_weird": "a bizarre real-sounding historical oddity, engineering stunt, or old-world bet",
        "what_if": "an escalating 'Imagine you...' hypothetical world-building mystery",
        "survival_twist": "a tense clever survival hack that everyone mocks until it saves the day",
        "heist_irony": "an audacious trick/con/plan with an ironic payoff",
        "science_paradox": "a counterintuitive everyday science or physics paradox wrapped in a funny story",
    }.get(mode, "an unforgettable paradox-driven story (odd real history, clever trick, survival hack, or 'what if' mystery)")

    topic_line = f"Specific story premise requested: {topic}" if topic else f"Invent a fresh, original, irresistible story (#{idx + 1}) in the style of: {mode_desc}."

    prompt = (
        "You are writing and directing a viral 9:16 3D Animated Short in the exact storytelling & visual style of @RicksClips3000.\n"
        f"{topic_line}\n\n"
        "RICKSCLIPS3000 SCRIPT FORMULA (follow strictly):\n"
        "1. Line 1 (`hook`): Paradox stated as a plain fact with immediate stakes (~10-16 words). NO intro, NO 'Hey guys', NO question.\n"
        "2. Lines 2-3 (`set`, `esc1`): Concrete setting (time of day, named everyman, exact number/object, sensory detail) + odd stubborn action.\n"
        "3. Lines 4-5 (`mock`, `reply`): A skeptic/crowd laughs and mocks with a funny quoted line; the hero gives a short deadpan reply.\n"
        "4. Line 6 (`esc2`): Early evidence looks like the hero failed; tension climbs.\n"
        "5. Line 7 (`wait`): A sharp mystery beat ('Wait... why did...?' or sudden reversal).\n"
        "6. Line 8 (`pivot`): Starts with 'You see,' — reveal the clever mechanism/physics/reason clearly.\n"
        "7. Line 9 (`analogy`): One crisp everyday visual analogy anyone pictures instantly.\n"
        "8. Line 10 (`end`): Short, ironic, satisfying payoff ending on the punchline word (no 'subscribe/follow').\n"
        "- Target ~155-215 total spoken words (~45-62 seconds at brisk 3.6 words/s).\n\n"
        "WORLD-BUILDING & MOVEMENT RULES:\n"
        f"- {world_rule}\n"
        "- Shift lighting mood purposefully (`day` or `bright` in setup -> `golden`/`sunset` on escalation -> `night` or `storm` on `wait`/`pivot` 'You see,' reveal -> `golden`/`day` or `night` on payoff).\n"
        "- Cast 3 characters (`hero`, `doubter`, `crowd1`) with bold contrasting shirt colors (`#RRGGBB`), varied `pattern_kind`/`details`/`hat`/`moust`/`glasses`, spaced clearly in stage bounds (`start_x` in [-3.5, 3.5], `start_z` in [-2.5, 2.5]).\n"
        "- Give characters CLEAN, PURPOSEFUL MOVEMENT across shots (`move_mode='walk'`/`'run'`/`'sneak'` moving 1.2m-3.2m across `[-4.0, 4.0] x [-3.5, 3.5]`), facing each other (`face_at`) or props (`point_at`), using `hop=true` on shocks/cheers and `glow=true` on `pivot`!\n"
        "- MAKE PROPS ACT OUT THE STORY: Spawn 1-3 story props and actively animate them with `prop_effect` (`pop_in`/`bob`/`spin`/`shake`/`melt`/`steam`/`smash`) and `prop_color_to` so changes described in narration happen visibly on screen.\n"
        "- Keep the science/twist STRICTLY consistent with the setup (no bait-and-switch contradictions, no repeated adjectives, keep dialogue punchy).\n"
        "- Camera choreography: ALWAYS target `cam_target` at whoever is speaking (`lip_sync=true`)! Start with `establish_crane`, use `track_follow` during walks/runs, `whip_pan` on `mock`/`reply`, `dolly_zoom` on `wait`, `orbit_reveal` on `pivot`, `wide_pullback` on `end`!\n"
        "- Add 2-4 crisp `cards` for time/place stamps (e.g. '1912 · HARBOR', '3 HOURS LATER', 'THE SECRET').\n"
    )

    feedback = ""
    last_err = None
    for attempt in range(1, 3):
        full_prompt = prompt if not feedback else f"{prompt}\n\nFIX VALIDATION ERROR:\n{feedback}"
        resp = gbg.call_gemini(
            client,
            model,
            full_prompt,
            gbg.make_config(
                types_mod,
                response_mime_type="application/json",
                response_schema=StoryEpisodeBundle,
                thinking_level="LOW",
            ),
            pace_sec=pace_sec,
        )
        bundle = resp.parsed or StoryEpisodeBundle.model_validate_json(resp.text)
        try:
            script_obj, cards_obj, story_obj = build_story_files(bundle)
            slug = gbg.make_unique_slug(date_prefix, bundle.slug_hint or "story", used_slugs)
            ep_dir = EPISODES_DIR / slug
            ep_dir.mkdir(parents=True, exist_ok=True)
            (ep_dir / "script.json").write_text(json.dumps(script_obj, indent=2, ensure_ascii=False), encoding="utf-8")
            (ep_dir / "cards.json").write_text(json.dumps(cards_obj, indent=2, ensure_ascii=False), encoding="utf-8")
            (ep_dir / "story.json").write_text(json.dumps(story_obj, indent=2, ensure_ascii=False), encoding="utf-8")
            subprocess.run([sys.executable, str(VALIDATE_SCRIPT), "--episode", slug], check=True)
            wc = sum(len(l["vo"].split()) for l in script_obj["lines"])
            return {
                "slug": slug,
                "title": script_obj["title"],
                "world": story_obj["world"],
                "words": wc,
                "est_seconds": round(wc / 3.6, 1),
            }
        except Exception as exc:
            last_err = exc
            feedback = str(exc)
            print(f"[story retry {attempt}/2] {feedback}", flush=True)

    raise RuntimeError(f"Failed generating valid story: {last_err}")


def main() -> None:
    ap = argparse.ArgumentParser(description="Generate RicksClips3000-style 3D story Shorts via Gemini API")
    ap.add_argument("--api-key", default="")
    ap.add_argument("--model", default=gbg.DEFAULT_MODEL)
    ap.add_argument("--count", type=int, default=1)
    ap.add_argument("--topic", default="", help="Optional custom story premise")
    ap.add_argument("--mode", default="auto", choices=["auto", "history_weird", "what_if", "survival_twist", "heist_irony", "science_paradox"])
    ap.add_argument("--world", default="auto", choices=["auto", *VALID_WORLDS])
    ap.add_argument("--manifest", default="")
    ap.add_argument("--pace", type=float, default=3.0)
    args = ap.parse_args()

    try:
        from google import genai
        from google.genai import types
    except ImportError as exc:
        raise SystemExit("google-genai is not installed. Run: pip install -U google-genai") from exc

    key = gbg.load_api_key(args.api_key)
    client = genai.Client(api_key=key)
    today = datetime.datetime.now().strftime("%Y-%m-%d")
    count = max(1, min(3, args.count))

    print(f"Generating {count} RicksClips3000-style story Short(s) via Gemini ({args.model})...", flush=True)
    used_slugs: set[str] = set()
    generated: list[dict] = []
    for i in range(count):
        info = generate_story(
            client=client,
            types_mod=types,
            model=args.model,
            topic=args.topic.strip(),
            mode=args.mode,
            preferred_world=args.world,
            used_slugs=used_slugs,
            date_prefix=today,
            pace_sec=args.pace,
            idx=i,
        )
        generated.append(info)
        print(f"  -> [{i + 1}/{count}] {info['title']} | world={info['world']} (~{info['est_seconds']}s) -> {info['slug']}", flush=True)

    if args.manifest:
        mpath = Path(args.manifest)
        mpath.parent.mkdir(parents=True, exist_ok=True)
        mpath.write_text(json.dumps(generated, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Story manifest saved: {mpath}", flush=True)
    print("Generated Story Slugs:", json.dumps([g["slug"] for g in generated]), flush=True)


if __name__ == "__main__":
    main()
