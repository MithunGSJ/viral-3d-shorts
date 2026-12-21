"""Generate RicksClips3000-style Director v2 3D story Shorts via Google Gemini API.

Uses gemini-helium by default (with sticky fallback rotation to gemini-4-helium /
gemini-3.8-flash on 503/404 spikes, zero custom temperature, strict Pydantic schema
with zero Optional / default fields for google-genai compatibility).

Usage:
    python tools/generate_story_gemini.py --count 1 [--topic "..."] [--world auto] --manifest /tmp/story_manifest.json
"""

from __future__ import annotations

import argparse
import datetime
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

TOOLS_DIR = Path(__file__).resolve().parent
REPO_ROOT = TOOLS_DIR.parent
EPISODES_DIR = REPO_ROOT / "episodes"
VALIDATE_SCRIPT = TOOLS_DIR / "validate_story.py"

sys.path.insert(0, str(TOOLS_DIR))
import generate_batch_gemini as gbg  # noqa: E402

VALID_WORLDS = (
    "town_street",
    "desert_rail",
    "harbor_dock",
    "forest_camp",
    "city_rooftop",
    "workshop_lab",
)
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
    "ecu_prop",
    "ecu_face",
    "low_dutch",
    "top_down",
    "diagram_board",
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
VALID_SPEAKERS = ("narrator", "hero", "doubter")
VALID_MUSIC_MOODS = ("setup", "tension", "dropout", "reveal", "payoff")
VALID_DIAGRAM_STYLES = ("cross_section", "compare", "bars", "arrows")
VALID_SFX_KINDS = (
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
)
SPEAKER_VOICE_MAP = {
    "narrator": {"voice": "en-US-ChristopherNeural", "pitch": "-2Hz", "rate": "-2%"},
    "doubter": {"voice": "en-US-BrianNeural", "pitch": "-4Hz", "rate": "+0%"},
    "hero": {"voice": "en-US-GuyNeural", "pitch": "+0Hz", "rate": "-4%"},
}

# Literal aliases for strict Pydantic schemas (no Optional / no default values)
WorldLit = Literal[
    "town_street", "desert_rail", "harbor_dock", "forest_camp", "city_rooftop", "workshop_lab"
]
MoodLit = Literal["day", "bright", "golden", "sunset", "night", "storm"]
CamLit = Literal[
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
    "ecu_prop",
    "ecu_face",
    "low_dutch",
    "top_down",
    "diagram_board",
]
PoseLit = Literal[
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
]
FaceLit = Literal[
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
]
PropLit = Literal[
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
]
HoldPropLit = Literal[
    "none",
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
]
BeatHoldPropLit = Literal[
    "keep",
    "none",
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
]
PropEffectLit = Literal["none", "bob", "spin", "shake", "pop_in", "melt", "steam", "smash", "slam"]
ActionLit = Literal["none", "slam_onto", "paint_stroke", "pick_up", "drop"]
SfxLit = Literal[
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
]
MusicMoodLit = Literal["setup", "tension", "dropout", "reveal", "payoff"]
DiagramStyleLit = Literal["cross_section", "compare", "bars", "arrows"]


# ---------- Strict Pydantic Schemas (no Optional / no default fields) ----------
class StoryLine(BaseModel):
    id: str = Field(description="Short snake_case id e.g. hook, set, esc1, mock, reply, esc2, wait, pivot, analogy, end")
    vo: str = Field(description="Punchy spoken English line. For hero/doubter speaker, write direct spoken dialogue without 'he said'.")
    speaker: Literal["narrator", "hero", "doubter"] = Field(description="Voice actor for this line: narrator, doubter (mock), or hero (reply)")


class StoryCard(BaseModel):
    text: str = Field(description="Short ALL CAPS time/place stamp <= 22 chars e.g. 1924 · HARBOR, 2 HOURS LATER")
    from_line: str
    to_line: str
    color: str = Field(description="High-contrast #RRGGBB hex like #facc15, #38bdf8, #ef4444")


class StoryCastMember(BaseModel):
    id: str = Field(description="hero, doubter, or crowd1")
    jacket: str
    jacket2: str
    pattern_kind: Literal["none", "vest", "stripes", "hstripes", "pinstripe", "plaid", "dots", "zigzag"]
    pattern_color: str
    details: list[
        Literal["hoodie", "polo", "tie", "bow", "vestBtn", "hanky", "buttons", "pocket", "strings", "zip", "belt", "collar"]
    ]
    hat: Literal["none", "cap", "nonla", "boonie", "beret", "pith"]
    hat_col: str
    cap_back: bool
    moust: bool
    glasses: bool
    tie_col: str
    hanky_col: str
    collar_col: str
    logo_col: str
    hold_prop: HoldPropLit = Field(description="Starting chunky hand-held prop kind or 'none'")
    start_x: float
    start_z: float


class StoryPropSpec(BaseModel):
    id: str
    kind: PropLit
    world: WorldLit
    color: str
    x: float
    z: float
    scale: float
    on_prop: str = Field(description="Optional support prop id (e.g. 'bet_barrel') to stack this prop ON TOP of, or empty string")


class ShotActorAction(BaseModel):
    actor_id: str
    pose: PoseLit
    mood: FaceLit
    move_mode: Literal["stay", "walk", "run", "sneak"]
    move_to_x: float
    move_to_z: float
    face_at: str = Field(description="Actor id or prop id to face, or empty string")
    point_at: str = Field(description="Actor id or prop id to point at, or empty string")
    action: ActionLit = Field(description="Physical verb choreography: none, slam_onto, paint_stroke, pick_up, or drop")
    action_target: str = Field(description="Target prop id for action (e.g. bet_barrel for slam_onto, black_crate for paint_stroke, bet_coins for pick_up), or empty string")
    hold_prop: BeatHoldPropLit = Field(description="Keep existing, 'none' to drop, or prop kind to hold")
    lip_sync: bool
    bubble: Literal["none", "!", "?", "*", "i"]
    hop: bool
    glow: bool


class StoryDiagramSpec(BaseModel):
    show: bool = Field(description="True only on pivot/analogy cutaway shots explaining physics/mechanics")
    title: str = Field(description="Short punchy board title <= 28 chars, or empty string")
    subtitle: str = Field(description="Crisp 3-7 word mechanism subtitle, or empty string")
    style: DiagramStyleLit
    labels: list[str] = Field(description="2-4 short diagram labels (<= 16 chars each), empty list if show=false")
    accent: str = Field(description="#RRGGBB accent color e.g. #38bdf8 or #facc15")


class StorySfxCue(BaseModel):
    at_word: str = Field(description="Single keyword from this line's vo to sync the SFX to, or empty string")
    at_frac: float = Field(description="0.0 to 0.95 fallback fraction within the line")
    kind: SfxLit


class ShotBeat(BaseModel):
    at_frac: float = Field(description="0.15 to 0.90 fraction through this line for the sub-shot visual beat")
    at_word: str = Field(description="Single spoken word from this line's vo triggering this cut/beat, or empty string")
    cam_preset: CamLit
    cam_target: str
    cam_to_target: str
    cam_prop_target: str
    prop_effect_id: str
    prop_effect: PropEffectLit
    prop_color_to: str = Field(description="Optional #RRGGBB tint to animate prop to, or empty string")
    actor_id: str = Field(description="Actor id to update on this beat, or empty string")
    actor_pose: PoseLit
    actor_mood: FaceLit
    actor_bubble: Literal["none", "!", "?", "*", "i"]
    actor_hop: bool
    actor_hold_prop: BeatHoldPropLit
    show_diagram: bool = Field(description="True to cut to this shot's diagram cutaway board on this beat")
    flash: bool = Field(description="True for crisp 4-frame white transition flash on dramatic beat")
    shake: float = Field(description="0.0 (none) to 1.0 (impact shake on smash/shock)")


class StoryShot(BaseModel):
    line_id: str
    world: WorldLit
    lighting: MoodLit
    music_mood: MusicMoodLit
    cam_preset: CamLit
    cam_target: str
    cam_to_target: str
    cam_prop_target: str
    prop_effect_id: str
    prop_effect: PropEffectLit
    prop_color_to: str = Field(description="Optional #RRGGBB hex to animate prop color to, or empty string")
    show_train: bool
    diagram: StoryDiagramSpec
    sfx_cues: list[StorySfxCue] = Field(description="0-2 crisp word-synced SFX cues for this shot")
    beats: list[ShotBeat] = Field(description="1-3 sub-shot visual beat changes inside this line so visuals shift every 1.5-3s")
    actor_actions: list[ShotActorAction]


class StoryEpisodeBundle(BaseModel):
    title: str = Field(description="Punchy story hook title <= 85 chars, NO #Shorts hashtag")
    description: str = Field(description="Short engaging story blurb + #Shorts #Storytelling #3DAnimation hashtags")
    premise: str
    slug_hint: str = Field(description="3-5 lowercase hyphenated words")
    primary_world: WorldLit
    opening_mood: MoodLit
    lines: list[StoryLine] = Field(description="9-10 tight spoken storytelling lines totaling ~155-185 words (44-52s)")
    cards: list[StoryCard] = Field(description="2-3 brief time/place stamps e.g. '1924 · HARBOR', '2 HOURS LATER'")
    cast: list[StoryCastMember] = Field(description="3 vivid characters with distinct outfits")
    props: list[StoryPropSpec] = Field(description="3-8 physical story props matching every key object in the script")
    shots: list[StoryShot] = Field(description="One shot matching every line_id in order, each with 1-3 beats[]")


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(v)))


def _lint_repeated_words(clean_lines: list[dict]) -> None:
    skip = {
        "because", "through", "nothing", "himself", "herself", "without", "between",
        "another", "morning", "evening", "against", "someone", "everyone", "anything",
        "seconds", "minutes", "hundred", "thousand", "million", "billion", "lantern",
        "captain", "foreman", "harbor", "desert", "workers", "buckets",
    }
    for ln in clean_lines:
        words = [w for w in re.findall(r"[a-z]+", ln["vo"].lower()) if len(w) >= 7 and w not in skip]
        seen: set[str] = set()
        for w in words:
            if w in seen:
                raise ValueError(f"Line '{ln['id']}' repeats adjective/word '{w}' — rewrite to remove repetition.")
            seen.add(w)


def _clean_diagram(spec: StoryDiagramSpec) -> dict | None:
    if not spec.show or not spec.title.strip():
        return None
    style = spec.style if spec.style in VALID_DIAGRAM_STYLES else "cross_section"
    labels = [re.sub(r"\s+", " ", x.strip())[:20] for x in spec.labels[:4] if x and x.strip()]
    out = {
        "title": re.sub(r"\s+", " ", spec.title.strip())[:32],
        "style": style,
        "labels": labels,
        "accent": gbg.normalize_hex(spec.accent, "#38bdf8"),
    }
    if spec.subtitle.strip():
        out["subtitle"] = re.sub(r"\s+", " ", spec.subtitle.strip())[:44]
    return out


def build_story_files(
    bundle: StoryEpisodeBundle, strict_lint: bool = False
) -> tuple[dict, list[dict], dict]:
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
        if total_words + wc > 215 and len(clean_lines) >= 6:
            break
        spk = ln.speaker if ln.speaker in VALID_SPEAKERS else "narrator"
        vp = SPEAKER_VOICE_MAP[spk]
        clean_lines.append(
            {
                "id": lid,
                "vo": vo,
                "speaker": spk,
                "voice": vp["voice"],
                "pitch": vp["pitch"],
                "rate": vp["rate"],
            }
        )
        total_words += wc

    if len(clean_lines) < 4:
        raise ValueError("Story script has fewer than 4 lines")
    if strict_lint:
        _lint_repeated_words(clean_lines)
        if total_words > 205:
            raise ValueError(f"Script has {total_words} words (target 155-185 words for 44-52s pacing).")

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
    for c in bundle.cards[:3]:
        txt = re.sub(r"\s+", " ", (c.text or "").strip().upper())[:26]
        if not txt:
            continue
        fl = c.from_line if c.from_line in valid_set else valid_ids[0]
        tl = c.to_line if (c.to_line == "end" or c.to_line in valid_set) else fl
        cards_obj.append(
            {
                "text": txt,
                "from": fl,
                "to": tl,
                "y": 0.145,
                "size": 70 if len(txt) <= 18 else 60,
                "color": gbg.normalize_hex(c.color, "#facc15"),
            }
        )

    default_coords = [(-1.3, 0.2), (1.35, 0.1), (2.75, -1.25)]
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
        if m.hold_prop in VALID_PROPS:
            cd["holdProp"] = m.hold_prop
        cast_out.append(cd)

    if not cast_ids:
        raise ValueError("Story cast is empty")
    primary_id = cast_ids[0]
    secondary_id = cast_ids[1] if len(cast_ids) > 1 else primary_id

    primary_world = bundle.primary_world if bundle.primary_world in VALID_WORLDS else "town_street"
    opening_mood = bundle.opening_mood if bundle.opening_mood in VALID_LIGHT_MOODS else "day"

    props_out: list[dict] = []
    prop_ids: set[str] = set()
    for i, p in enumerate(bundle.props[:8]):
        pid = re.sub(r"[^a-z0-9_]", "", (p.id or f"prop{i}").lower()) or f"prop{i}"
        if pid in prop_ids:
            pid = f"{pid}_{i}"
        prop_ids.add(pid)
        prop_entry: dict = {
            "id": pid,
            "kind": p.kind if p.kind in VALID_PROPS else "crate",
            "world": p.world if p.world in VALID_WORLDS else primary_world,
            "color": gbg.normalize_hex(p.color, "#d98a38"),
            "x": round(clamp(p.x, -4.2, 4.2), 2),
            "z": round(clamp(p.z, -4.5, 2.2), 2),
            "scale": round(clamp(p.scale, 0.55, 1.8), 2),
        }
        on_p = (p.on_prop or "").strip()
        if on_p and on_p != pid:
            prop_entry["onProp"] = on_p
        props_out.append(prop_entry)

    shots_by_line = {s.line_id: s for s in bundle.shots if s.line_id in valid_set}
    shots_out: list[dict] = []
    for li, ln in enumerate(clean_lines):
        lid = ln["id"]
        rs = shots_by_line.get(lid) or (bundle.shots[li] if li < len(bundle.shots) else None)
        w = rs.world if (rs and rs.world in VALID_WORLDS) else primary_world
        m = rs.lighting if (rs and rs.lighting in VALID_LIGHT_MOODS) else opening_mood
        mm = rs.music_mood if (rs and rs.music_mood in VALID_MUSIC_MOODS) else (
            "dropout" if lid == "wait" else
            "reveal" if lid in ("pivot", "analogy") else
            "payoff" if li == len(clean_lines) - 1 else
            "tension" if lid == "esc2" else "setup"
        )
        preset = rs.cam_preset if (rs and rs.cam_preset in VALID_CAM_PRESETS) else (
            "establish_crane" if li == 0 else "wide_pullback" if li == len(clean_lines) - 1 else "hero_low"
        )
        tgt = rs.cam_target if (rs and rs.cam_target in cast_ids) else (
            secondary_id if ln["speaker"] == "doubter" else primary_id
        )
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
            if ac and ac.action in ("slam_onto", "paint_stroke", "pick_up", "drop"):
                ad["action"] = ac.action
                if ac.action_target in prop_ids:
                    ad["actionTarget"] = ac.action_target
            if ac and ac.hold_prop in VALID_PROPS:
                ad["holdProp"] = ac.hold_prop
            elif ac and ac.hold_prop == "none":
                ad["holdProp"] = "none"
            if ac and (ac.lip_sync or ad["pose"] == "talk"):
                ad["lipSyncLine"] = lid
            if ac and ac.bubble in ("!", "?", "*", "i"):
                ad["bubble"] = ac.bubble
            if ac and ac.hop:
                ad["hop"] = True
            if ac and ac.glow:
                ad["glow"] = True
            actor_map[cid] = ad

        so: dict = {"lineId": lid, "world": w, "mood": m, "musicMood": mm, "cam": cam, "cast": actor_map}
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

        diag_obj = _clean_diagram(rs.diagram) if rs else None
        beat_list: list[dict] = []
        any_beat_diagram = False
        if rs:
            for b in sorted(rs.beats[:3], key=lambda x: clamp(x.at_frac, 0.05, 0.95)):
                bp = b.cam_preset if b.cam_preset in VALID_CAM_PRESETS else preset
                btgt = b.cam_target if b.cam_target in cast_ids else tgt
                bcam: dict = {"preset": bp, "target": btgt}
                if b.cam_to_target in cast_ids:
                    bcam["toTarget"] = b.cam_to_target
                if b.cam_prop_target in prop_ids:
                    bcam["propTarget"] = b.cam_prop_target
                bd: dict = {"atFrac": round(clamp(b.at_frac, 0.05, 0.95), 2), "cam": bcam}
                aw = re.sub(r"[^a-zA-Z0-9'-]", "", (b.at_word or "").strip())
                if aw:
                    bd["atWord"] = aw
                if b.prop_effect_id in prop_ids and (b.prop_effect != "none" or b.prop_color_to.strip()):
                    bpa: dict = {}
                    if b.prop_effect != "none":
                        bpa["effect"] = b.prop_effect
                    if b.prop_color_to.strip():
                        bpa["colorTo"] = gbg.normalize_hex(b.prop_color_to, "#1e293b")
                    bd["propAnims"] = {b.prop_effect_id: bpa}
                if b.actor_id in cast_ids:
                    ba: dict = {
                        "pose": b.actor_pose if b.actor_pose in VALID_POSES else "idle",
                        "mood": b.actor_mood if b.actor_mood in VALID_FACE_MOODS else "calm",
                    }
                    if b.actor_bubble in ("!", "?", "*", "i"):
                        ba["bubble"] = b.actor_bubble
                    if b.actor_hop:
                        ba["hop"] = True
                    if b.actor_hold_prop in VALID_PROPS:
                        ba["holdProp"] = b.actor_hold_prop
                    elif b.actor_hold_prop == "none":
                        ba["holdProp"] = "none"
                    bd["cast"] = {b.actor_id: ba}
                if diag_obj and (b.show_diagram or bp == "diagram_board"):
                    bd["diagram"] = diag_obj
                    any_beat_diagram = True
                if b.flash:
                    bd["flash"] = True
                if b.shake > 0.05:
                    bd["shake"] = round(clamp(b.shake, 0.0, 1.0), 2)
                beat_list.append(bd)

        if diag_obj and (preset == "diagram_board" or not any_beat_diagram):
            so["diagram"] = diag_obj
        if beat_list:
            so["beats"] = beat_list

        if rs and rs.sfx_cues:
            sfx_out: list[dict] = []
            for sc in rs.sfx_cues[:2]:
                if sc.kind not in VALID_SFX_KINDS:
                    continue
                entry: dict = {"atFrac": round(clamp(sc.at_frac, 0.0, 0.95), 2), "kind": sc.kind}
                sw = re.sub(r"[^a-zA-Z0-9'-]", "", (sc.at_word or "").strip())
                if sw:
                    entry["atWord"] = sw
                sfx_out.append(entry)
            if sfx_out:
                so["sfxCues"] = sfx_out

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
        f"Set primary_world='{preferred_world}' and use purposeful lighting shifts across acts (day -> golden -> storm/night -> golden)."
        if preferred_world in VALID_WORLDS
        else "Pick the BEST matching world(s) from town_street, desert_rail, harbor_dock, forest_camp, city_rooftop, workshop_lab — switch worlds if the analogy/reveal calls for a distinct setting!"
    )
    mode_desc = {
        "history_weird": "a bizarre real-sounding historical oddity, engineering stunt, or old-world bet",
        "what_if": "an escalating 'Imagine you...' hypothetical world-building mystery",
        "survival_twist": "a tense clever survival hack everyone mocks until it saves the day",
        "heist_irony": "an audacious trick/con/plan with an ironic earned payoff",
        "science_paradox": "a counterintuitive everyday science or physics paradox wrapped in a tight funny story",
    }.get(mode, "an unforgettable paradox-driven story (odd real history, clever trick, survival hack, or science paradox)")

    topic_line = f"Specific story premise requested: {topic}" if topic else f"Invent a fresh, original, irresistible story (#{idx + 1}) in the style of: {mode_desc}."
    props_csv = ", ".join(VALID_PROPS)
    cams_csv = ", ".join(VALID_CAM_PRESETS)

    prompt = (
        "You are writing and directing a 9/10 viral 9:16 3D Animated Short in the style of @RicksClips3000.\n"
        f"{topic_line}\n\n"
        "TIGHT VIRAL NARRATION FORMULA (50-60s at ~165-175 WPM, ~145-165 total spoken words, 9-10 lines):\n"
        "VOICE & STORYTELLING STYLE (critical — sound like a gripping storyteller, NOT a plot summary!):\n"
        "- Write in **present tense** for immediacy ('It's 1938...', 'The foreman slams...', 'By midnight, the box drops...'), with crisp lean verbs and contractions.\n"
        "- NO stacked adjectives or literary blurb prose (write 'a wooden crate', NOT 'a sun-baked crate'; 'noon in the desert yard', NOT 'under the brutal desert rail yard noon').\n"
        "- Include 1 dry ironic contrast pair (like 'Luckily... / Unluckily...' or claim-vs-reality) and 1 direct viewer analogy ('Ever notice...?' / 'Picture holding...').\n"
        "- **EXACT title-to-prop consistency:** The main object in `title` MUST be the exact same object named in `hook`/`esc1`/`pivot` and spawned in `props[]` (never title it 'Iron Roof' if the script says 'crate'!).\n\n"
        "LINE-BY-LINE ARC:\n"
        "1. Line 1 (`hook`, speaker='narrator', <=14 words): Open mid-action with a shocking paradox stated as plain fact. NO intro, NO 'Hey guys', NO question.\n"
        "2. Lines 2-3 (`set`, `esc1`, speaker='narrator'): Vivid setting + named hero + explicit STAKES/BET (wager, prize, or wallet on the line) + odd physical action using ONLY props you spawn.\n"
        "3. Line 4 (`mock`, speaker='doubter'): Short direct spoken taunt ONLY (NO 'The foreman roared,' wrapper).\n"
        "4. Line 5 (`reply`, speaker='hero'): Short deadpan spoken reply ONLY (NO 'Sal said,' wrapper).\n"
        "5. Line 6 (`esc2`, speaker='narrator'): Early signs look like the hero failed; tension climbs (`music_mood='tension'`).\n"
        "6. Line 7 (`wait`, speaker='narrator'): Sharp mystery reversal starting with 'Wait...' (`music_mood='dropout'`).\n"
        "7. Line 8 (`pivot`, speaker='narrator'): Starts with 'You see,' — reveal the TRUE mechanism clearly (`music_mood='reveal'`). ZERO retcons!\n"
        "8. Line 9 (`analogy`, speaker='narrator'): One scientifically ACCURATE everyday second-person analogy shown on a diagram board or prop comparison (`music_mood='reveal'`).\n"
        "9. Line 10 (`end`, speaker='narrator'): Short ironic payoff collecting the bet set up earlier, echoing the hook to LOOP seamlessly back to frame 1! NO 'subscribe/follow'.\n\n"
        "STRICT QUALITY RULES:\n"
        "- ZERO retcons or science contradictions (every detail in `pivot`/`analogy` MUST match `hook`/`esc1`/`esc2` physically!).\n"
        "- ZERO repeated adjectives/long words inside the same line (never repeat 'blistering... blistering').\n"
        "- For `diagram.style='compare'`, put strictly **2 short labels** (left box vs right box, <=14 chars each) — never a 3rd dangling label.\n"
        "- ONLY mention objects that you actually spawn from the renderable prop list below (3-8 props):\n"
        f"  PROPS: {props_csv}\n"
        "- Give characters chunky `hold_prop` items (e.g., paintbrush, hammer, teapot, cup, wallet, lantern, book) when acting!\n"
        "- **LITERAL VERB-TO-ACTION RULE (CRITICAL):** Show every physical verb ON SCREEN:\n"
        "  * Whenever an object sits ON another object (e.g. coins on a barrel, cup on a crate), set `on_prop='<support_prop_id>'` so it stacks on top cleanly (NEVER spawn two props at the same ground x,z!).\n"
        "  * If narration says 'slammed X on Y', give the actor `hold_prop`, `action='slam_onto'`, `action_target='<Y_id>'`, and put `X` with `on_prop='<Y_id>'`.\n"
        "  * If narration says 'painted X', give the actor `hold_prop='paintbrush'`, `action='paint_stroke'`, `action_target='<X_id>'`, plus `prop_color_to`.\n"
        "  * If narration says 'scooped/grabbed/picked up X', give the actor `action='pick_up'`, `action_target='<X_id>'`, and `hold_prop` matching `X`.\n"
        "- Keep `shake` at `0.0` on normal dialogue/reveal beats! Only set `shake=0.35..0.5` on literal physical smashes/slams (and NEVER combine `dolly_zoom` + `flash` + `shake`).\n\n"
        "DIRECTOR V2 VISUAL BEATS & CAMERA CHOREOGRAPHY (every 1.5-3s visual shift!):\n"
        f"- {world_rule}\n"
        f"- CAM PRESETS: {cams_csv}\n"
        "- Each shot MUST include 1-3 `beats[]` triggered by `at_word` (a word inside that line's `vo`) or `at_frac`, shifting camera framing (e.g. `establish_crane` -> `ecu_prop` -> `ots_actor`, `whip_pan` -> `ecu_face`, `dolly_zoom` -> `low_dutch`, `orbit_reveal` -> `diagram_board`, `top_down` -> `wide_pullback`)!\n"
        "- On `pivot` and/or `analogy`, set `diagram.show=true` with a crisp `style` (`cross_section`/`compare`/`bars`/`arrows`), short `title` (<=28 chars), `subtitle`, and 2-4 labels (<=16 chars), and trigger `show_diagram=true` / `cam_preset='diagram_board'` on the explaining beat!\n"
        "- Add 0-2 crisp `sfx_cues` per shot synced to `at_word` (e.g. `brush`, `steam`, `melt`, `bubbles`, `smash`, `crack`, `pour`, `coins`, `hammer`, `laugh`, `gasp`, `reveal`, `whoosh`, `pop`, `ding`, `thud`, `heartbeat`, `splash`).\n"
        "- Cast 3 characters (`hero`, `doubter`, `crowd1`) with bold contrasting shirt colors (`#RRGGBB`), varied patterns/hats/moust/glasses, spaced in `start_x` [-3.5, 3.5], `start_z` [-2.5, 2.5]. Give clean walking/pointing/reaction acting, `hop=true` on shocks, `glow=true` on `pivot`!\n"
        "- Keep `cards` to 2-3 ultra-short stamps (<=20 chars, e.g. '1924 · HARBOR', '2 HOURS LATER').\n"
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
            script_obj, cards_obj, story_obj = build_story_files(bundle, strict_lint=(attempt == 1))
            slug = gbg.make_unique_slug(date_prefix, bundle.slug_hint or "story", used_slugs)
            ep_dir = EPISODES_DIR / slug
            ep_dir.mkdir(parents=True, exist_ok=True)
            (ep_dir / "script.json").write_text(json.dumps(script_obj, indent=2, ensure_ascii=False), encoding="utf-8")
            (ep_dir / "cards.json").write_text(json.dumps(cards_obj, indent=2, ensure_ascii=False), encoding="utf-8")
            (ep_dir / "story.json").write_text(json.dumps(story_obj, indent=2, ensure_ascii=False), encoding="utf-8")
            subprocess.run([sys.executable, str(VALIDATE_SCRIPT), "--episode", slug], check=True)
            wc = sum(len(l["vo"].split()) for l in script_obj["lines"])
            n_beats = sum(len(s.get("beats") or []) for s in story_obj["shots"])
            return {
                "slug": slug,
                "title": script_obj["title"],
                "world": story_obj["world"],
                "words": wc,
                "props": len(story_obj["props"]),
                "beats": n_beats,
                "est_seconds": round(wc / 2.85, 1),
            }
        except Exception as exc:
            last_err = exc
            feedback = str(exc)
            print(f"[story retry {attempt}/2] {feedback}", flush=True)

    raise RuntimeError(f"Failed generating valid story: {last_err}")


def main() -> None:
    ap = argparse.ArgumentParser(description="Generate RicksClips3000-style Director v2 3D story Shorts via Gemini API")
    ap.add_argument("--api-key", default="")
    ap.add_argument("--model", default=gbg.DEFAULT_MODEL)
    ap.add_argument("--count", type=int, default=1)
    ap.add_argument("--topic", default="", help="Optional custom story premise")
    ap.add_argument(
        "--mode",
        default="auto",
        choices=["auto", "history_weird", "what_if", "survival_twist", "heist_irony", "science_paradox"],
    )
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

    print(f"Generating {count} Director v2 story Short(s) via Gemini ({args.model})...", flush=True)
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
        print(
            f"  -> [{i + 1}/{count}] {info['title']} | world={info['world']} | "
            f"props={info['props']} | beats={info['beats']} (~{info['est_seconds']}s) -> {info['slug']}",
            flush=True,
        )

    if args.manifest:
        mpath = Path(args.manifest)
        mpath.parent.mkdir(parents=True, exist_ok=True)
        mpath.write_text(json.dumps(generated, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Story manifest saved: {mpath}", flush=True)
    print("Generated Story Slugs:", json.dumps([g["slug"] for g in generated]), flush=True)


if __name__ == "__main__":
    main()
