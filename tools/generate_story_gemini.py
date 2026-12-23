"""Generate RicksClips3000-style Director v2 3D story Shorts via Google Gemini API.

Two-stage creative engine:
- Stage 1 (Ideation): Generates 5 genuinely distinct story pitches across varied
  domains, narrative archetypes, and 3D worlds using ONLY cooled-down-safe renderable
  props (zero pink-elephant negative prompting), programmatically rejects overlap with
  recent Drive titles/descriptions, local episodes, props, nouns, names, and clichés,
  and selects the freshest, highest-curiosity, most visually clear pitch.
- Stage 2 (Direction): Writes the script, cast wardrobe, props, shots, sub-shot beats,
  optional diagrams, and SFX cues strictly around the winning pitch with tight literal
  VO-to-visual binding and post-build lints/sanitization.

Uses gemini-helium by default (with sticky fallback rotation to gemini-4-helium /
gemini-3.8-flash on 503/404 spikes, zero custom temperature, strict Pydantic schemas
with zero Optional / default fields for google-genai compatibility).

Usage:
    python tools/generate_story_gemini.py --count 1 [--topic "..."] [--world auto] --manifest /tmp/story_manifest.json
"""

from __future__ import annotations

import argparse
import datetime
import json
import re
import secrets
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
VALID_DOMAINS = (
    "history",
    "architecture",
    "psychology",
    "engineering",
    "heist_bluff",
    "law_crime",
    "nature",
    "sports_games",
    "economics",
    "transit",
    "food_craft",
    "illusion",
)
VALID_ARCHETYPES = (
    "heist_bluff",
    "courtroom_twist",
    "urban_myth",
    "what_if_chain",
    "survival_dilemma",
    "market_con",
    "mechanical_sleight",
    "social_experiment",
)
LEGACY_MODE_ALIASES = {
    "history_weird": "urban_myth",
    "what_if": "what_if_chain",
    "survival_twist": "survival_dilemma",
    "heist_irony": "heist_bluff",
    "science_paradox": "mechanical_sleight",
}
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
DomainLit = Literal[
    "history",
    "architecture",
    "psychology",
    "engineering",
    "heist_bluff",
    "law_crime",
    "nature",
    "sports_games",
    "economics",
    "transit",
    "food_craft",
    "illusion",
]
ArchetypeLit = Literal[
    "heist_bluff",
    "courtroom_twist",
    "urban_myth",
    "what_if_chain",
    "survival_dilemma",
    "market_con",
    "mechanical_sleight",
    "social_experiment",
]


# ---------- Strict Pydantic Schemas (no Optional / no default fields) ----------
class StoryPitch(BaseModel):
    pitch_id: str = Field(description="p1 through p5")
    title: str = Field(description="Curiosity-driven YouTube Shorts title <= 78 chars, no hashtags")
    domain: DomainLit = Field(description="Primary real-world domain for this pitch")
    archetype: ArchetypeLit = Field(description="Narrative archetype driving the plot rhythm")
    world: WorldLit = Field(description="Best matching procedural 3D world")
    era: str = Field(description="Specific year or setting phrase e.g. '1974', '1998', 'present day'")
    premise: str = Field(description="2-sentence concrete premise with clear physical cause-and-effect")
    hook_line: str = Field(description="Punchy <= 14 word opening line introducing the surprise")
    twist_reveal: str = Field(description="Clever non-cliche twist or payoff in 1 concise sentence")
    hero_props: list[PropLit] = Field(description="2-4 distinct renderable prop kinds driving visible on-screen action")
    stakes_type: str = Field(description="What is at risk e.g. reputation, freedom, heirloom, contract, secret, deadline, job")
    visual_peak_moment: str = Field(description="One unmistakable physical action the 3D camera can clearly frame on solid props")
    novelty_note: str = Field(description="Why this concept feels fresh, surprising, and completely distinct")
    needs_diagram: bool = Field(description="True only if a simple bars/arrows/compare chart genuinely clarifies the reveal")
    curiosity_score: int = Field(description="1-10 viewer retention and curiosity score")
    visual_clarity_score: int = Field(description="1-10 score for depicting this cleanly with solid 3D props and zero hidden liquids")


class StoryPitchList(BaseModel):
    pitches: list[StoryPitch] = Field(description="5 genuinely distinct story pitches from varied domains, archetypes, and worlds")


class StoryLine(BaseModel):
    id: str = Field(description="Short snake_case beat id matching the chosen archetype e.g. cold_open, setup, clue, snag, turn, reveal, payoff")
    vo: str = Field(description="Punchy present-tense spoken English line. For hero/doubter speaker, write direct spoken dialogue with no 'he said' wrapper.")
    speaker: Literal["narrator", "hero", "doubter"] = Field(description="Voice actor: narrator, hero, or doubter (use hero/doubter only when spoken dialogue truly fits)")


class StoryCard(BaseModel):
    text: str = Field(description="Short ALL CAPS stamp <= 22 chars e.g. '1983 · ROOFTOP', 'COURT EXHIBIT B'")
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
    hold_prop: HoldPropLit = Field(description="Starting chunky hand-held prop kind or 'none' (use 'none' if the prop starts on stage or gets picked up later)")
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
    on_prop: str = Field(description="Support prop id from props[] to stack flat ON TOP of, or empty string")


class ShotActorAction(BaseModel):
    actor_id: str
    pose: PoseLit
    mood: FaceLit
    move_mode: Literal["stay", "walk", "run", "sneak"]
    move_to_x: float
    move_to_z: float
    face_at: str = Field(description="Actor id or prop id in this shot's world to face, or empty string")
    point_at: str = Field(description="Actor id or prop id in this shot's world to point at, or empty string")
    action: ActionLit = Field(description="Physical verb choreography: none, slam_onto, paint_stroke, pick_up, or drop")
    action_target: str = Field(description="Target prop id from props[] in this shot's world for the action, or empty string")
    hold_prop: BeatHoldPropLit = Field(description="Keep existing, 'none' to drop, or prop kind to hold")
    lip_sync: bool
    bubble: Literal["none", "!", "?", "*", "i"]
    hop: bool
    glow: bool


class StoryDiagramSpec(BaseModel):
    show: bool = Field(description="True only when the winning pitch requests a simple visual graphic (needs_diagram=true); otherwise false")
    title: str = Field(description="Short punchy board title <= 28 chars, or empty string")
    subtitle: str = Field(description="Crisp 3-7 word subtitle, or empty string")
    style: DiagramStyleLit
    labels: list[str] = Field(description="2 labels for 'compare' or 2-4 labels for 'bars'/'arrows'/'cross_section' (<= 16 chars each), empty list if show=false")
    accent: str = Field(description="#RRGGBB accent color e.g. #38bdf8 or #facc15")


class StorySfxCue(BaseModel):
    at_word: str = Field(description="Single word copied verbatim (>=3 chars) from this line's vo to sync the SFX to, or empty string")
    at_frac: float = Field(description="0.0 to 0.95 fallback fraction within the line")
    kind: SfxLit


class ShotBeat(BaseModel):
    at_frac: float = Field(description="0.15 to 0.90 fraction through this line for the sub-shot visual beat")
    at_word: str = Field(description="Single spoken word copied verbatim (>=3 chars) from this line's vo triggering this beat, or empty string")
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
    show_diagram: bool = Field(description="True to show this shot's diagram board on this beat (only if diagram.show=true)")
    flash: bool = Field(description="True for crisp transition flash on dramatic reveal beat (never with dolly_zoom)")
    shake: float = Field(description="0.0 on normal beats, 0.25-0.45 only on literal physical slams/smashes")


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
    beats: list[ShotBeat] = Field(description="1-3 sub-shot visual beat changes inside this line so framing evolves every 1.5-3s")
    actor_actions: list[ShotActorAction]


class StoryEpisodeBundle(BaseModel):
    title: str = Field(description="Punchy story hook title <= 85 chars matching the winning pitch, NO #Shorts hashtag")
    description: str = Field(description="Short engaging story blurb + #Shorts #Storytelling #3DAnimation hashtags")
    premise: str
    slug_hint: str = Field(description="3-5 lowercase hyphenated words")
    primary_world: WorldLit
    opening_mood: MoodLit
    lines: list[StoryLine] = Field(description="8-10 tight spoken storytelling lines totaling ~140-175 words (42-52s)")
    cards: list[StoryCard] = Field(description="1-3 brief ALL CAPS scene/exhibit/time stamps")
    cast: list[StoryCastMember] = Field(description="3 distinct characters with contrasting outfits matching the supplied palette")
    props: list[StoryPropSpec] = Field(description="2-7 physical story props matching every key object mentioned in the script")
    shots: list[StoryShot] = Field(description="One shot matching every line_id in order, each with 1-3 beats[]")


# ---------- Cooldown, Geometry & Narrative Variety Constants ----------
# Cold-start baseline cooldown prevents repeating recent published story concepts
# even when Drive only contains the newest upload (only enforced during auto-invention).
DEFAULT_COOLED_PROPS: frozenset[str] = frozenset({
    "ice_block",
    "paint_bucket",
    "paintbrush",
    "barrel",
    "robe_figure",
})
DEFAULT_COOLED_NAMES: frozenset[str] = frozenset({
    "sal",
    "bruno",
    "soren",
    "arthur",
})
DEFAULT_COOLED_NOUNS: frozenset[str] = frozenset({
    "ice",
    "icing",
    "melt",
    "melts",
    "melting",
    "melted",
    "overflow",
    "overflows",
    "overflowed",
    "buoyancy",
    "crate",
    "crates",
    "barrel",
    "barrels",
    "chalk",
    "charcoal",
    "nomad",
    "insulated",
    "insulation",
    "freezing",
    "frozen",
    "lukewarm",
    "puddle",
    "thermal",
    "radiant",
})

# Keywords linking text (titles/descriptions/VO) back to renderable prop kinds
PROP_WORD_MAP: dict[str, tuple[str, ...]] = {
    "crate": ("crate", "crates"),
    "barrel": ("barrel", "barrels", "cask", "keg"),
    "gold_pile": ("gold", "bullion", "bars"),
    "coin_stack": ("coin", "coins", "penny", "quarters"),
    "sack": ("sack", "sacks", "burlap", "bag"),
    "trophy": ("trophy", "trophies", "chalice"),
    "bomb_timer": ("bomb", "fuse", "dynamite"),
    "chest": ("chest", "vault", "strongbox", "trunk"),
    "flask": ("flask", "beaker", "vial", "potion"),
    "anvil": ("anvil",),
    "rock_boulder": ("boulder", "rock"),
    "signpost": ("signpost", "sign"),
    "pedestal": ("pedestal", "plinth"),
    "briefcase": ("briefcase", "case"),
    "book": ("book", "ledger", "diary", "manual"),
    "lantern": ("lantern", "lamp"),
    "ice_block": ("ice", "glacier", "frost"),
    "paint_bucket": ("paint", "bucket", "tar", "chalk"),
    "paintbrush": ("paintbrush", "brush", "roller"),
    "hammer": ("hammer", "mallet"),
    "teapot": ("teapot", "kettle"),
    "cup": ("cup", "mug", "teacup"),
    "wallet": ("wallet", "billfold", "purse"),
    "scales": ("scale", "scales", "balance"),
    "clock": ("clock", "alarm", "stopwatch"),
    "chart_board": ("chart", "chalkboard", "scoreboard"),
    "robe_figure": ("nomad", "robe"),
    "coal_pile": ("coal", "charcoal", "embers"),
    "wood_plank": ("plank", "planks", "board"),
}

# Separate unambiguous noun aliases for VO-to-prop strict checks (avoids homonyms like "court case", "signs a lease", "prison bars", "bank balance")
VO_STRICT_PROP_ALIASES: dict[str, tuple[str, ...]] = {
    "trophy": ("trophy", "trophies", "chalice"),
    "bomb_timer": ("bomb", "dynamite"),
    "chest": ("chest", "strongbox"),
    "flask": ("flask", "beaker", "vial"),
    "anvil": ("anvil",),
    "briefcase": ("briefcase",),
    "book": ("ledger", "diary"),
    "lantern": ("lantern",),
    "hammer": ("hammer", "mallet"),
    "teapot": ("teapot", "kettle"),
    "wallet": ("wallet", "billfold"),
    "scales": ("scales",),
    "clock": ("clock", "stopwatch"),
    "coin_stack": ("coins",),
    "gold_pile": ("bullion",),
}

# Props whose physical surface cannot realistically steam or melt
THERMAL_STEAM_PROPS: frozenset[str] = frozenset({"teapot", "flask", "cup", "ice_block"})
MELTABLE_PROPS: frozenset[str] = frozenset({"ice_block"})

# Words that are too generic to act as cooldown nouns
GENERIC_STOPWORDS: frozenset[str] = frozenset({
    "about", "after", "again", "against", "before", "being", "between", "could",
    "every", "first", "found", "great", "hours", "house", "inside", "later",
    "leave", "local", "might", "money", "never", "night", "other", "people",
    "place", "right", "round", "secret", "short", "since", "small", "something",
    "still", "story", "their", "there", "these", "thing", "think", "those",
    "three", "today", "under", "until", "watch", "where", "which", "while",
    "whole", "world", "would", "wrong", "years", "shorts", "storytelling",
    "animation", "video", "youtube", "check", "called", "makes", "takes",
    "refused", "forgot", "simple", "entire", "everyone", "nobody", "single",
    "straight", "actually", "caught", "turned", "started", "walked", "looked",
    "behind", "across", "almost", "always", "already", "another", "because",
    "block", "blocks", "case", "sign", "bars", "balance", "board",
    "this", "that", "with", "from", "into", "your", "have", "been", "were",
    "what", "when", "will", "just", "more", "very", "some", "only", "here",
    "both", "does", "even", "then", "them", "they", "than", "also", "over",
    "down", "back", "each", "kept", "made", "goes", "went", "said", "told",
})

# High-probability cliché patterns caught programmatically in Stage 1 pitches
CLICHE_PATTERNS: tuple[tuple[str, str], ...] = (
    (r"\b(ice\s+block|floating\s+ice|melting\s+ice|ice\s+cube)\b", "ice_cliche"),
    (r"\b(paint(ed|ing)?\s+.{0,18}\b(black|white)|black\s+vs\.?\s*white)\b", "paint_contrast_cliche"),
    (r"\b(water\s+barrel|overflow(ed|s|ing)?\s+(the\s+)?barrel|barrel\s+overflow)\b", "barrel_overflow_cliche"),
    (r"\b(float(s|ing|ed)?|submerg(e|ed|ing)|sink(s|ing)?)\s+(in|inside|into)\s+(a\s+|the\s+)?(barrel|crate|chest|sack)\b", "closed_container_physics"),
    (r"\b(buoyancy|thermal\s+mass|radiant\s+cooling|heat\s+absorption)\b", "textbook_physics_cliche"),
    (r"\b(bet|bets|wager|wagers)\s+.{0,24}\b(gold|coins?|wallet)\b", "gold_wager_cliche"),
    (r"\b(two|three|2|3)\s+hours\s+later\b", "time_skip_cliche"),
    (r"\byou\s+see,\s*", "you_see_catchphrase"),
    (r"\bdesert\s+nomad\b", "nomad_cliche"),
)

ARCHETYPE_BLUEPRINTS: dict[str, dict[str, object]] = {
    "heist_bluff": {
        "summary": "an audacious con, decoy swap, or bluff where confidence hides the real target",
        "beats": "cold_open (mid-con move) -> target (what looks guarded) -> decoy (flashy distraction) -> blind_spot (why guards relax) -> snag (moment it nearly breaks) -> reveal (the hidden swap) -> irony (who pays the price) -> loop_out",
        "pivot_style": "Snap back to the earlier detail hiding in plain sight — do NOT open with 'You see,' or 'Wait...'.",
        "end_style": "Hero leaves with the real prize while the proud target stares at the decoy.",
    },
    "courtroom_twist": {
        "summary": "a legal loophole, contract technicality, courtroom trial, or detective exhibit flip",
        "beats": "charge (absurd accusation/verdict) -> claim (airtight-sounding case) -> exhibit (ordinary object brought forward) -> pushback (rival smug line) -> detail (tiny overlooked clue) -> rule (the exact loophole or test) -> verdict (room flips) -> echo_out",
        "pivot_style": "Expose the tiny wording flaw, timestamp, or physical discrepancy — NO science-textbook lecture.",
        "end_style": "The accuser gets caught by the exact rule they relied on.",
    },
    "urban_myth": {
        "summary": "a strange local habit, architectural quirk, or real-feeling historical rumor with a surprising origin",
        "beats": "oddity (weird thing locals accept) -> setting (exact year & spot) -> rumor (popular wrong explanation) -> test (one skeptic checks closer) -> clue (unexpected mark or sound) -> origin (the practical trick behind it) -> ripple (how it shaped the place) -> loop_out",
        "pivot_style": "Peel back the rumor cleanly by naming who actually built it and why.",
        "end_style": "Circle back to the landmark so viewers re-read the opening hook in a new light.",
    },
    "what_if_chain": {
        "summary": "an escalating 'Suppose...' hypothetical chain reaction across people, rules, or machines",
        "beats": "suppose (bold single change) -> ripple1 (minute one consequence) -> ripple2 (crowd overreacts) -> glitch (unexpected bottleneck) -> crisis (peak absurdity) -> workaround (clever exploit emerges) -> aftermath (new weird normal) -> loop_out",
        "pivot_style": "Trace the domino trigger directly — snappy, visual, escalating cause and effect.",
        "end_style": "End with one dry ironic image tying straight back to the opening 'Suppose...' line.",
    },
    "survival_dilemma": {
        "summary": "a ticking-clock dilemma or breakdown solved with counterintuitive street smarts",
        "beats": "crisis (problem strikes immediately) -> gear (limited tools visible) -> bad_call (obvious move fails fast) -> gamble (weird desperate move) -> tension (looks dead wrong) -> turn (the clever payoff kicks in) -> proof (clear visible result) -> close_out",
        "pivot_style": "Show why the obvious instinct would have failed and how the weird move saved the clock.",
        "end_style": "Dry relief line + subtle grin callback to the crisis item.",
    },
    "market_con": {
        "summary": "an auction, shop, pricing illusion, or incentive trap where greed backfires on the cleverest buyer",
        "beats": "bargain (too-good deal on display) -> frenzy (crowd piles in) -> boast (buyer gloats) -> glitch (odd number or clue appears) -> hidden_rule (who actually rigged the price) -> reversal (value flips overnight) -> sting (the real winner collects) -> echo_out",
        "pivot_style": "Follow the incentive — reveal who made the real profit behind the obvious sticker price.",
        "end_style": "The crowd realizes the 'steal' just funded the seller's real victory.",
    },
    "mechanical_sleight": {
        "summary": "a clever lock, clockwork, lever, scale, or illusionist prop trick with a satisfying physical reveal",
        "beats": "impossible_task (looks unbreakable/rigged) -> prop_setup (2 clean props placed) -> assumption (obvious guess voiced) -> trigger (the timed move hits) -> surprise (unexpected motion/outcome) -> mechanism (simple mechanical trick) -> demo (clean visual proof) -> button_out",
        "pivot_style": "Point straight at the moving part, weight shift, or timing gap — keep it concrete and tactile.",
        "end_style": "Reset or hand back the prop with a deadpan callback.",
    },
    "social_experiment": {
        "summary": "a public rule, psychology trap, or reverse-psychology stunt that exposes predictable crowd behavior",
        "beats": "rule_drop (odd sign or offer posted) -> bait (first reaction) -> pile_on (ego or herd takes over) -> quiet_wait (hero watches calmly) -> flip (one tiny reveal breaks the spell) -> reason (human quirk exposed) -> reversal (outcome flips) -> grin_out",
        "pivot_style": "Name the exact human blind spot (status, urgency, anchoring, loss aversion) in plain street language.",
        "end_style": "One crisp closing beat proving the crowd played itself.",
    },
}

# Rich rotating wardrobe palettes — zero green-vest hero / yellow-hat doubter rut
WARDROBE_PALETTES: list[tuple[tuple[str, str], tuple[str, str], tuple[str, str]]] = [
    (("#e11d48", "#9f1239"), ("#1d4ed8", "#1e3a8a"), ("#d97706", "#92400e")),
    (("#0284c7", "#075985"), ("#9333ea", "#581c87"), ("#dc2626", "#991b1b")),
    (("#c2410c", "#7c2d12"), ("#334155", "#0f172a"), ("#0891b2", "#155e75")),
    (("#7c3aed", "#4c1d95"), ("#be123c", "#881337"), ("#475569", "#1e293b")),
    (("#0f766e", "#115e59"), ("#ea580c", "#9a3412"), ("#6d28d9", "#4c1d95")),
    (("#be185d", "#831843"), ("#0369a1", "#0c4a6e"), ("#65a30d", "#3f6212")),
    (("#b45309", "#78350f"), ("#4338ca", "#312e81"), ("#0d9488", "#115e59")),
    (("#4f46e5", "#312e81"), ("#dc2626", "#7f1d1d"), ("#0e7490", "#164e63")),
]

HERO_NAME_POOL = [
    "Mara", "Theo", "Nadia", "Bram", "Kira", "Devon", "Otis", "Tess",
    "Lina", "Gabe", "Priya", "Jules", "Ren", "Nora", "Felix", "Toby",
    "Celia", "Milo", "Sonia", "Ira", "Veda", "Quinn", "Owen", "Farah",
]
RIVAL_NAME_POOL = [
    "Vance", "Gordy", "Margo", "Hector", "Rory", "Clyde", "Betsy", "Dax",
    "Tessa", "Sloane", "Kessler", "Wanda", "Bramwell", "Niles", "Pruitt", "Vera",
    "Alder", "Garrett", "Cleo", "Ramon", "Hollis", "Silas", "Tamsin", "Orson",
]

NEWS_MARKERS = ("source:", "#consumeralert", "recall", "fda ", "usda ", "cpsc ", "data breach", "phishing scam")
STORY_MARKERS = ("#storytelling", "#ricksclips", "ricksclips", "director v", "he refused", "she refused", "never ", "bet his", "bet her")

STORY_SEED_BANK: list[dict[str, str]] = [
    {"archetype": "courtroom_twist", "domain": "law_crime", "world": "town_street", "seed": "A tailor signs a lease promising rent until the town clock stops, then hides a brass wrench near the pendulum every Sunday."},
    {"archetype": "heist_bluff", "domain": "heist_bluff", "world": "city_rooftop", "seed": "A jeweler carries an empty leather briefcase across a crowded rooftop plaza while the real trophy rides in a battered delivery sack."},
    {"archetype": "market_con", "domain": "economics", "world": "town_street", "seed": "An auctioneer sells a tarnished teapot for triple price by letting two fake bidders whisper about a secret stamp beneath the base."},
    {"archetype": "mechanical_sleight", "domain": "illusion", "world": "workshop_lab", "seed": "A locksmith bets a rival can open a brass chest in thirty seconds—until the rival realizes the keyhole itself is a decoy latch."},
    {"archetype": "social_experiment", "domain": "psychology", "world": "town_street", "seed": "A cafe owner posts a signpost charging half-price only to rude customers, and watches polite regulars accidentally double their tips."},
    {"archetype": "urban_myth", "domain": "transit", "world": "desert_rail", "seed": "A station clerk moves a warning signpost fifty feet closer to the canyon bridge every winter so freight crews brake before fog hits."},
    {"archetype": "survival_dilemma", "domain": "engineering", "world": "forest_camp", "seed": "Stranded before a midnight radio check, a surveyor rigs a brass mirror and tin clock spring to signal across three dark ridges."},
    {"archetype": "what_if_chain", "domain": "economics", "world": "city_rooftop", "seed": "Suppose every rooftop courier pays a fine for arriving one minute early—within a week, the whole skyline jams up on purpose."},
    {"archetype": "courtroom_twist", "domain": "food_craft", "world": "harbor_dock", "seed": "A dock inspector catches a spice merchant using rigged brass scales by dropping one identical copper coin on both pans after switching sides."},
    {"archetype": "heist_bluff", "domain": "sports_games", "world": "town_street", "seed": "A pool hustler deliberately loses three games using a crooked wooden plank cue, then swaps to his balanced wallet-case rod for the finale."},
    {"archetype": "urban_myth", "domain": "architecture", "world": "city_rooftop", "seed": "Everyone thinks the crooked pedestal on the civic roof is storm damage, until an architect spots the brass compass bolt holding it skewed."},
    {"archetype": "market_con", "domain": "history", "world": "desert_rail", "seed": "A rail broker buys worthless boulder land near a siding just to force a rival railroad to buy his signpost shortcut at ten times cost."},
    {"archetype": "mechanical_sleight", "domain": "engineering", "world": "workshop_lab", "seed": "A watchmaker sets a ticking alarm clock atop an anvil so the faint harmonic vibration shakes a jammed vault pin loose without keys."},
    {"archetype": "social_experiment", "domain": "psychology", "world": "harbor_dock", "seed": "A ferry captain places a velvet rope and pedestal around an ordinary bench and suddenly passengers fight for the worst seat on the pier."},
    {"archetype": "survival_dilemma", "domain": "nature", "world": "forest_camp", "seed": "Before a sudden storm hits camp, a ranger wedges a spare wooden plank at a slant against a rock boulder to redirect runoff clear of the gear."},
    {"archetype": "what_if_chain", "domain": "transit", "world": "desert_rail", "seed": "Suppose town clocks jumped back ten minutes every time a freight horn blew—tickets, shift changes, and duels would turn into total chaos."},
    {"archetype": "courtroom_twist", "domain": "law_crime", "world": "workshop_lab", "seed": "A forged ledger book fools every banker until a junior clerk points at the wet-ink hammer blot stamped backwards on page twelve."},
    {"archetype": "heist_bluff", "domain": "illusion", "world": "harbor_dock", "seed": "A stage magician announces he will vanish a harbor pedestal chest under a tarp—then simply wheels out a hollow mirror-front twin."},
]


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(v)))


def _tokenize_words(text: str, min_len: int = 1) -> list[str]:
    return [w for w in re.findall(r"[a-z0-9]+", (text or "").lower()) if len(w) >= min_len]


def _normalize_word_token(word: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (word or "").lower())


def _extract_props_from_text(text: str) -> set[str]:
    tokens = set(_tokenize_words(text, min_len=2))
    found: set[str] = set()
    for kind, aliases in PROP_WORD_MAP.items():
        if any(a in tokens for a in aliases):
            found.add(kind)
    return found


def _extract_nouns_from_text(text: str) -> set[str]:
    return {
        w for w in _tokenize_words(text, min_len=4)
        if w not in GENERIC_STOPWORDS and not w.isdigit()
    }


def _extract_names_from_text(text: str) -> set[str]:
    pool = {n.lower() for n in HERO_NAME_POOL + RIVAL_NAME_POOL} | set(DEFAULT_COOLED_NAMES)
    return set(_tokenize_words(text, min_len=3)) & pool


def _is_likely_story_entry(title: str, body: str) -> bool:
    comb = f"{title}\n{body}".lower()
    if any(m in comb for m in NEWS_MARKERS):
        return False
    if any(m in comb for m in STORY_MARKERS):
        return True
    # Older story titles typically start with "Why This ...", "He/She ...", or reference historical years
    if re.search(r"^(why this|he |she |the man who|the woman who|imagine )", title.strip().lower()):
        return True
    if re.search(r"\b1[6-9]\d{2}\b", comb):
        return True
    return False


def _clean_title_stem(raw: str) -> str:
    t = re.sub(r"\s*\(Director v\d+(?:\.\d+)?\)\s*$", "", (raw or "").strip(), flags=re.I)
    t = re.sub(r"\s*\(Gemini Narrator\)\s*$", "", t, flags=re.I)
    t = re.sub(r"\s*\(v\d+[^)]*\)\s*$", "", t, flags=re.I)
    return re.sub(r"\s+", " ", t).strip()


def _lint_repeated_words(clean_lines: list[dict]) -> None:
    skip = {
        "because", "through", "nothing", "himself", "herself", "without", "between",
        "another", "morning", "evening", "against", "someone", "everyone", "anything",
        "seconds", "minutes", "hundred", "thousand", "million", "billion",
    }
    for ln in clean_lines:
        words = [w for w in re.findall(r"[a-z]+", ln["vo"].lower()) if len(w) >= 7 and w not in skip]
        seen: set[str] = set()
        for w in words:
            if w in seen:
                raise ValueError(f"Line '{ln['id']}' repeats word '{w}' — rewrite cleanly without repetition.")
            seen.add(w)


def _has_on_prop_cycle(props_out: list[dict]) -> str | None:
    parent = {p["id"]: p.get("onProp", "") for p in props_out}
    for pid in parent:
        seen: set[str] = set()
        cur = pid
        while cur:
            if cur in seen:
                return pid
            seen.add(cur)
            cur = parent.get(cur, "")
    return None


def _clean_diagram(spec: StoryDiagramSpec) -> dict | None:
    if not spec.show or not spec.title.strip():
        return None
    style = spec.style if spec.style in VALID_DIAGRAM_STYLES else "bars"
    labels = [re.sub(r"\s+", " ", x.strip())[:20] for x in spec.labels[:4] if x and x.strip()]
    if style == "compare":
        labels = labels[:2]
    out = {
        "title": re.sub(r"\s+", " ", spec.title.strip())[:32],
        "style": style,
        "labels": labels,
        "accent": gbg.normalize_hex(spec.accent, "#38bdf8"),
    }
    if spec.subtitle.strip():
        out["subtitle"] = re.sub(r"\s+", " ", spec.subtitle.strip())[:44]
    return out


def _detect_vo_prop_mentions(vo: str) -> list[str]:
    tokens = set(_tokenize_words(vo, min_len=3))
    hits: list[str] = []
    for kind, aliases in VO_STRICT_PROP_ALIASES.items():
        if any(a in tokens for a in aliases):
            hits.append(kind)
    return hits


def _build_vo_token_set(vo: str) -> set[str]:
    return {_normalize_word_token(w) for w in re.findall(r"[a-zA-Z0-9'-]+", vo or "") if len(_normalize_word_token(w)) >= 3}


def build_story_files(
    bundle: StoryEpisodeBundle,
    strict_lint: bool = False,
    *,
    cooldown_props: set[str] | frozenset[str] | None = None,
    cooldown_nouns: set[str] | frozenset[str] | None = None,
    expect_diagram: bool | None = None,
    character_names: dict[str, str] | None = None,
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
        if total_words + wc > 210 and len(clean_lines) >= 6:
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
        if total_words > 195:
            raise ValueError(f"Script has {total_words} words (target 140-175 words for 42-52s pacing).")
        if total_words < 95:
            raise ValueError(f"Script has only {total_words} words (target 140-175 words).")

    # Cooldown guards during auto-generation strict pass
    if strict_lint and cooldown_nouns:
        hook_text = f"{bundle.title} {clean_lines[0]['vo']}".lower()
        hook_tokens = set(_tokenize_words(hook_text, min_len=3))
        bad_nouns = sorted(hook_tokens & set(cooldown_nouns))
        if bad_nouns:
            raise ValueError(f"Title/hook overlaps cooled-down concept words: {', '.join(bad_nouns[:5])}. Rewrite around fresh objects.")

    # Solid-container geometry check across VO lines
    closed_re = re.compile(r"\b(float\w*|submerg\w*|sink\w*|overflow\w*|inside)\b.{0,24}\b(barrel|crate|chest|sack)\b", re.I)
    if strict_lint:
        for ln in clean_lines:
            if closed_re.search(ln["vo"]):
                raise ValueError(
                    f"Line '{ln['id']}' describes liquid/floating/interior action inside a solid closed prop: '{ln['vo']}'. "
                    "Keep all visible action on solid exteriors or stacked flat on top."
                )

    valid_ids = [l["id"] for l in clean_lines]
    valid_set = set(valid_ids)
    line_text_by_id = {l["id"]: l["vo"] for l in clean_lines}
    line_tokens_by_id = {l["id"]: _build_vo_token_set(l["vo"]) for l in clean_lines}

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

    default_coords = [(-1.35, 0.2), (1.35, 0.1), (2.75, -1.25)]
    cast_out: list[dict] = []
    cast_ids: list[str] = []
    cast_start_hold: dict[str, str] = {}
    for i, m in enumerate(bundle.cast[:3]):
        cid = re.sub(r"[^a-z0-9_]", "", (m.id or f"actor{i}").lower()) or f"actor{i}"
        if cid in cast_ids:
            cid = f"{cid}_{i}"
        cast_ids.append(cid)
        dx, dz = default_coords[i % len(default_coords)]
        cd: dict = {
            "id": cid,
            "jacket": gbg.normalize_hex(m.jacket, "#e11d48"),
            "jacket2": gbg.normalize_hex(m.jacket2, "#9f1239"),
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
            cast_start_hold[cid] = m.hold_prop
        cast_out.append(cd)

    if not cast_ids:
        raise ValueError("Story cast is empty")
    primary_id = cast_ids[0]
    secondary_id = cast_ids[1] if len(cast_ids) > 1 else primary_id

    primary_world = bundle.primary_world if bundle.primary_world in VALID_WORLDS else "town_street"
    opening_mood = bundle.opening_mood if bundle.opening_mood in VALID_LIGHT_MOODS else "day"

    props_out: list[dict] = []
    prop_ids: set[str] = set()
    prop_world_map: dict[str, str] = {}
    prop_kind_map: dict[str, str] = {}
    for i, p in enumerate(bundle.props[:8]):
        pid = re.sub(r"[^a-z0-9_]", "", (p.id or f"prop{i}").lower()) or f"prop{i}"
        if pid in prop_ids:
            pid = f"{pid}_{i}"
        kind = p.kind if p.kind in VALID_PROPS else "briefcase"
        if strict_lint and cooldown_props and kind in cooldown_props:
            raise ValueError(f"Prop '{pid}' uses cooled-down kind '{kind}'. Replace it with a fresh prop from the allowed list.")
        pw = p.world if p.world in VALID_WORLDS else primary_world
        prop_ids.add(pid)
        prop_world_map[pid] = pw
        prop_kind_map[pid] = kind
        prop_entry: dict = {
            "id": pid,
            "kind": kind,
            "world": pw,
            "color": gbg.normalize_hex(p.color, "#d98a38"),
            "x": round(clamp(p.x, -4.2, 4.2), 2),
            "z": round(clamp(p.z, -4.5, 2.2), 2),
            "scale": round(clamp(p.scale, 0.55, 1.8), 2),
        }
        on_p = re.sub(r"[^a-z0-9_]", "", (p.on_prop or "").strip().lower())
        if on_p and on_p != pid:
            prop_entry["onProp"] = on_p
        props_out.append(prop_entry)

    # Validate & sanitize onProp references (must exist, share world, and have no cycles)
    for p in props_out:
        op = p.get("onProp")
        if not op:
            continue
        if op not in prop_ids:
            if strict_lint:
                raise ValueError(f"Prop '{p['id']}' sets on_prop='{op}', which is not in props[].")
            p.pop("onProp", None)
        elif prop_world_map.get(op) != p["world"]:
            if strict_lint:
                raise ValueError(f"Prop '{p['id']}' ({p['world']}) cannot stack on_prop='{op}' in different world ({prop_world_map.get(op)}).")
            p.pop("onProp", None)
    cycle_pid = _has_on_prop_cycle(props_out)
    if cycle_pid:
        if strict_lint:
            raise ValueError(f"Prop '{cycle_pid}' is part of a circular on_prop stack.")
        for p in props_out:
            p.pop("onProp", None)

    # Strict check: key renderable prop nouns in VO must exist in props[] or cast holdProp
    if strict_lint:
        spawned_kinds = set(prop_kind_map.values()) | set(cast_start_hold.values())
        for s_shot in bundle.shots:
            for a_act in s_shot.actor_actions:
                if a_act.hold_prop in VALID_PROPS:
                    spawned_kinds.add(a_act.hold_prop)
            for b in s_shot.beats:
                if b.actor_hold_prop in VALID_PROPS:
                    spawned_kinds.add(b.actor_hold_prop)
        all_vo = " ".join(l["vo"] for l in clean_lines)
        missing_props = [k for k in _detect_vo_prop_mentions(all_vo) if k not in spawned_kinds]
        if missing_props:
            raise ValueError(
                f"Script names prop(s) {missing_props} that are not spawned in props[] or hold_prop. "
                "Either spawn matching prop kind(s) or rewrite the wording."
            )

    shots_by_line = {s.line_id: s for s in bundle.shots if s.line_id in valid_set}
    shots_out: list[dict] = []
    n_lines = len(clean_lines)
    active_hold: dict[str, str] = dict(cast_start_hold)

    for li, ln in enumerate(clean_lines):
        lid = ln["id"]
        vo_text = line_text_by_id[lid]
        vo_tokens = line_tokens_by_id[lid]
        vo_low = vo_text.lower()
        rs = shots_by_line.get(lid) or (bundle.shots[li] if li < len(bundle.shots) else None)
        w = rs.world if (rs and rs.world in VALID_WORLDS) else primary_world
        m = rs.lighting if (rs and rs.lighting in VALID_LIGHT_MOODS) else opening_mood

        # Lighting sanity check against explicit time-of-day words in VO
        if strict_lint:
            if re.search(r"\b(hot sun|bright sun|blazing sun|bright noon|midday sun|noon sun)\b", vo_low) and m in ("night", "storm", "sunset"):
                raise ValueError(f"Shot '{lid}' VO describes bright sun/noon, but lighting='{m}'. Use 'day' or 'bright'.")
            if re.search(r"\b(midnight|pitch dark|pitch black night)\b", vo_low) and m in ("day", "bright"):
                raise ValueError(f"Shot '{lid}' VO describes night/darkness, but lighting='{m}'. Use 'night' or 'storm'.")

        frac_pos = li / max(1, n_lines - 1)
        default_mm = (
            "payoff" if li == n_lines - 1 else
            "reveal" if frac_pos >= 0.72 else
            "dropout" if frac_pos >= 0.58 else
            "tension" if frac_pos >= 0.40 else
            "setup"
        )
        mm = rs.music_mood if (rs and rs.music_mood in VALID_MUSIC_MOODS) else default_mm
        preset = rs.cam_preset if (rs and rs.cam_preset in VALID_CAM_PRESETS) else (
            "establish_crane" if li == 0 else "wide_pullback" if li == n_lines - 1 else "hero_low"
        )
        tgt = rs.cam_target if (rs and rs.cam_target in cast_ids) else (
            secondary_id if ln["speaker"] == "doubter" else primary_id
        )
        cam: dict = {"preset": preset, "target": tgt}
        if rs and rs.cam_to_target in cast_ids:
            cam["toTarget"] = rs.cam_to_target
        elif preset in ("establish_crane", "two_shot", "whip_pan", "wide_pullback", "action_tilt"):
            cam["toTarget"] = secondary_id if tgt == primary_id else primary_id

        if rs and rs.cam_prop_target:
            if rs.cam_prop_target in prop_ids and prop_world_map.get(rs.cam_prop_target) == w:
                cam["propTarget"] = rs.cam_prop_target
            elif strict_lint:
                raise ValueError(f"Shot '{lid}' cam_prop_target='{rs.cam_prop_target}' is missing or belongs to another world (shot world={w}).")

        # Speaker / named character framing check
        if strict_lint and preset not in ("diagram_board", "ecu_prop", "top_down", "ots_prop"):
            framed = {tgt, cam.get("toTarget", "")}
            if ln["speaker"] in cast_ids and ln["speaker"] not in framed:
                raise ValueError(f"Shot '{lid}' speaker is '{ln['speaker']}', but camera frames {sorted(x for x in framed if x)}.")
            elif character_names and ln["speaker"] == "narrator":
                named_ids = [
                    cid for cid, nm in character_names.items()
                    if cid in cast_ids and nm and re.search(rf"\b{re.escape(nm.lower())}\b", vo_low)
                ]
                if len(named_ids) == 1 and named_ids[0] not in framed:
                    # Only enforce when the line is clearly driven by that single character
                    if re.search(rf"\b{re.escape(character_names[named_ids[0]].lower())}\s+(grabs|drops|opens|slams|pulls|bets|checks|walks|runs|points|holds|steals|swaps)\b", vo_low):
                        raise ValueError(f"Shot '{lid}' VO centers on '{named_ids[0]}' ({character_names[named_ids[0]]}), but camera frames {sorted(x for x in framed if x)}.")

        actor_map: dict[str, dict] = {}
        raw_acts = {a.actor_id: a for a in (rs.actor_actions if rs else []) if a.actor_id in cast_ids}
        shot_actions_seen: set[tuple[str, str]] = set()
        for cid in cast_ids:
            ac = raw_acts.get(cid)
            ad: dict = {
                "pose": ac.pose if (ac and ac.pose in VALID_POSES) else ("talk" if cid == tgt else "idle"),
                "mood": ac.mood if (ac and ac.mood in VALID_FACE_MOODS) else ("serious" if cid == tgt else "listen"),
            }
            if ac and ac.move_mode in ("walk", "run", "sneak"):
                ad["moveMode"] = ac.move_mode
                ad["moveTo"] = [round(clamp(ac.move_to_x, -4.6, 4.6), 2), round(clamp(ac.move_to_z, -4.5, 4.2), 2)]
            if ac and ac.face_at:
                if ac.face_at in cast_ids or (ac.face_at in prop_ids and prop_world_map.get(ac.face_at) == w):
                    ad["faceAt"] = ac.face_at
                elif strict_lint:
                    raise ValueError(f"Shot '{lid}' actor '{cid}' face_at='{ac.face_at}' missing or in wrong world.")
            if ac and ac.point_at:
                if ac.point_at in cast_ids or (ac.point_at in prop_ids and prop_world_map.get(ac.point_at) == w):
                    ad["pointAt"] = ac.point_at
                elif strict_lint:
                    raise ValueError(f"Shot '{lid}' actor '{cid}' point_at='{ac.point_at}' missing or in wrong world.")
            if ac and ac.action in ("slam_onto", "paint_stroke", "pick_up", "drop"):
                if ac.action_target in prop_ids and prop_world_map.get(ac.action_target) == w:
                    ad["action"] = ac.action
                    ad["actionTarget"] = ac.action_target
                    shot_actions_seen.add((ac.action, prop_kind_map[ac.action_target]))
                elif strict_lint:
                    raise ValueError(f"Shot '{lid}' actor '{cid}' action='{ac.action}' needs a valid action_target in world '{w}' (got '{ac.action_target}').")
            if ac and ac.hold_prop in VALID_PROPS:
                ad["holdProp"] = ac.hold_prop
                active_hold[cid] = ac.hold_prop
            elif ac and ac.hold_prop == "none":
                ad["holdProp"] = "none"
                active_hold.pop(cid, None)

            # Tie lipSyncLine cleanly to the actual speaking character on dialogue lines
            if ln["speaker"] in cast_ids:
                if cid == ln["speaker"]:
                    ad["lipSyncLine"] = lid
            elif ac and (ac.lip_sync or ad["pose"] == "talk"):
                ad["lipSyncLine"] = lid

            if ac and ac.bubble in ("!", "?", "*", "i"):
                ad["bubble"] = ac.bubble
            if ac and ac.hop:
                ad["hop"] = True
            if ac and ac.glow:
                ad["glow"] = True
            actor_map[cid] = ad

        # Guard against duplicate hero prop at frame 0 (holding X while X sits untouched in world)
        if strict_lint and li == 0:
            world_prop_kinds_here = {prop_kind_map[pid] for pid, pw in prop_world_map.items() if pw == w}
            for cid, hkind in active_hold.items():
                if hkind in world_prop_kinds_here:
                    has_handoff = any(k == hkind and act in ("slam_onto", "pick_up", "drop") for act, k in shot_actions_seen)
                    if not has_handoff:
                        raise ValueError(
                            f"Opening shot '{lid}' gives '{cid}' hold_prop='{hkind}' while a second '{hkind}' already sits in world '{w}'. "
                            "Set cast hold_prop='none' until an explicit pick_up/drop beat."
                        )

        # VO carry/grab verb alignment check
        if strict_lint and re.search(r"\b(walks off with|runs off with|carries|steals|grabs|picks up)\b", vo_low):
            mentioned = _detect_vo_prop_mentions(vo_text)
            if mentioned:
                held_now = set(active_hold.values())
                beat_holds = {
                    b.actor_hold_prop for b in (rs.beats if rs else []) if b.actor_hold_prop in VALID_PROPS
                }
                picked_kinds = {k for act, k in shot_actions_seen if act in ("pick_up", "slam_onto")}
                if not (set(mentioned) & (held_now | beat_holds | picked_kinds)):
                    raise ValueError(
                        f"Shot '{lid}' VO says an actor grabs/carries/takes {mentioned}, "
                        "but no actor holds or picks up that prop kind in this shot."
                    )

        so: dict = {"lineId": lid, "world": w, "mood": m, "musicMood": mm, "cam": cam, "cast": actor_map}

        if rs and rs.prop_effect_id and (rs.prop_effect != "none" or rs.prop_color_to.strip()):
            if rs.prop_effect_id in prop_ids and prop_world_map.get(rs.prop_effect_id) == w:
                pk = prop_kind_map[rs.prop_effect_id]
                eff = rs.prop_effect
                if eff == "melt" and pk not in MELTABLE_PROPS:
                    if strict_lint:
                        raise ValueError(f"Shot '{lid}' prop_effect='melt' cannot be used on '{pk}'.")
                    eff = "none"
                elif eff == "steam" and pk not in THERMAL_STEAM_PROPS:
                    if strict_lint:
                        raise ValueError(f"Shot '{lid}' prop_effect='steam' cannot be used on '{pk}'.")
                    eff = "none"
                if eff != "none" or rs.prop_color_to.strip():
                    pa: dict = {}
                    if eff != "none":
                        pa["effect"] = eff
                    if rs.prop_color_to.strip():
                        pa["colorTo"] = gbg.normalize_hex(rs.prop_color_to, "#1e293b")
                    so["propAnims"] = {rs.prop_effect_id: pa}
            elif strict_lint:
                raise ValueError(f"Shot '{lid}' prop_effect_id='{rs.prop_effect_id}' missing or in different world.")

        if w == "desert_rail":
            if rs and rs.show_train:
                so["train"] = {"x0": -34 + li * 4, "x1": 16 + li * 4, "visible": True}
            else:
                so["train"] = {"visible": False}

        diag_obj = None
        if rs and expect_diagram is not False:
            if strict_lint and rs.diagram.show and rs.diagram.style == "compare":
                raw_labels = [x.strip() for x in rs.diagram.labels if x and x.strip()]
                if len(raw_labels) != 2:
                    raise ValueError(f"Shot '{lid}' diagram.style='compare' must have strictly 2 labels (got {len(raw_labels)}).")
            diag_obj = _clean_diagram(rs.diagram)
        elif rs and expect_diagram is False and rs.diagram.show and strict_lint:
            raise ValueError(f"Shot '{lid}' set diagram.show=true even though the chosen pitch does not need a diagram. Keep diagram.show=false.")

        beat_list: list[dict] = []
        any_beat_diagram = False
        if rs:
            sorted_beats = sorted(rs.beats[:3], key=lambda x: clamp(x.at_frac, 0.05, 0.95))
            last_frac = -1.0
            for bi, b in enumerate(sorted_beats):
                bfrac = round(clamp(b.at_frac, 0.05, 0.95), 2)
                if bfrac - last_frac < 0.08:
                    bfrac = round(min(0.95, last_frac + 0.08), 2)
                last_frac = bfrac

                bp = b.cam_preset if b.cam_preset in VALID_CAM_PRESETS else preset
                if bp == "diagram_board" and not diag_obj:
                    bp = "ecu_prop" if cam.get("propTarget") else "hero_low"
                btgt = b.cam_target if b.cam_target in cast_ids else tgt
                bcam: dict = {"preset": bp, "target": btgt}
                if b.cam_to_target in cast_ids:
                    bcam["toTarget"] = b.cam_to_target
                if b.cam_prop_target:
                    if b.cam_prop_target in prop_ids and prop_world_map.get(b.cam_prop_target) == w:
                        bcam["propTarget"] = b.cam_prop_target
                    elif strict_lint:
                        raise ValueError(f"Shot '{lid}' beat[{bi}] cam_prop_target='{b.cam_prop_target}' missing or in wrong world.")
                bd: dict = {"atFrac": bfrac, "cam": bcam}

                aw = re.sub(r"[^a-zA-Z0-9'-]", "", (b.at_word or "").strip())
                aw_norm = _normalize_word_token(aw)
                if aw:
                    if len(aw_norm) >= 3 and aw_norm in vo_tokens:
                        bd["atWord"] = aw
                    elif strict_lint:
                        raise ValueError(f"Shot '{lid}' beat[{bi}] at_word='{aw}' does not appear verbatim (>=3 chars) in line vo: '{vo_text}'.")

                if b.prop_effect_id and (b.prop_effect != "none" or b.prop_color_to.strip()):
                    if b.prop_effect_id in prop_ids and prop_world_map.get(b.prop_effect_id) == w:
                        pk = prop_kind_map[b.prop_effect_id]
                        beff = b.prop_effect
                        if beff == "melt" and pk not in MELTABLE_PROPS:
                            beff = "none"
                        elif beff == "steam" and pk not in THERMAL_STEAM_PROPS:
                            beff = "none"
                        if beff != "none" or b.prop_color_to.strip():
                            bpa: dict = {}
                            if beff != "none":
                                bpa["effect"] = beff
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
                        active_hold[b.actor_id] = b.actor_hold_prop
                    elif b.actor_hold_prop == "none":
                        ba["holdProp"] = "none"
                        active_hold.pop(b.actor_id, None)
                    bd["cast"] = {b.actor_id: ba}

                if diag_obj and (b.show_diagram or bp == "diagram_board"):
                    bd["diagram"] = diag_obj
                    any_beat_diagram = True
                if b.flash and bp not in ("dolly_zoom", "diagram_board"):
                    bd["flash"] = True
                if b.shake > 0.05 and bp not in ("dolly_zoom", "diagram_board"):
                    bd["shake"] = round(clamp(b.shake, 0.0, 0.55), 2)
                beat_list.append(bd)

        if diag_obj and (preset == "diagram_board" or not any_beat_diagram):
            so["diagram"] = diag_obj
        if beat_list:
            so["beats"] = beat_list

        if rs and rs.sfx_cues:
            sfx_out: list[dict] = []
            for ci, sc in enumerate(rs.sfx_cues[:2]):
                if sc.kind not in VALID_SFX_KINDS:
                    continue
                entry: dict = {"atFrac": round(clamp(sc.at_frac, 0.0, 0.95), 2), "kind": sc.kind}
                sw = re.sub(r"[^a-zA-Z0-9'-]", "", (sc.at_word or "").strip())
                sw_norm = _normalize_word_token(sw)
                if sw:
                    if len(sw_norm) >= 3 and sw_norm in vo_tokens:
                        entry["atWord"] = sw
                    elif strict_lint:
                        raise ValueError(f"Shot '{lid}' sfx_cues[{ci}] at_word='{sw}' does not appear verbatim (>=3 chars) in line vo: '{vo_text}'.")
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


# ---------- History & Concept/Prop/Noun Cooldown ----------
def load_avoid_history(avoid_dir: str = "", max_scan_files: int = 150) -> dict:
    """Scan Drive output dir + local episodes/ safely for titles, props, nouns, names, and worlds."""
    titles: list[str] = []
    seen_titles: set[str] = set()
    story_texts: list[str] = []
    cooled_props: set[str] = set(DEFAULT_COOLED_PROPS)
    cooled_nouns: set[str] = set(DEFAULT_COOLED_NOUNS)
    cooled_names: set[str] = set(DEFAULT_COOLED_NAMES)
    cooled_worlds: list[str] = []
    story_count = 0
    drive_status = "not_configured"

    def _add_title(raw: str) -> bool:
        t = _clean_title_stem(raw)
        key = t.lower()
        if t and len(t) >= 6 and key not in seen_titles:
            seen_titles.add(key)
            titles.append(t)
            return True
        return False

    def _record_story_text(title: str, body: str, extra_props: set[str] | None = None, world: str = "") -> None:
        nonlocal story_count
        story_count += 1
        comb = f"{title} {body}".strip()
        if len(story_texts) < 40:
            story_texts.append(comb[:400])
        cooled_props.update(_extract_props_from_text(comb))
        if extra_props:
            cooled_props.update(p for p in extra_props if p in VALID_PROPS)
        cooled_nouns.update(_extract_nouns_from_text(title))
        cooled_names.update(_extract_names_from_text(comb))
        if world in VALID_WORLDS and world not in cooled_worlds and len(cooled_worlds) < 3:
            cooled_worlds.append(world)

    if avoid_dir:
        ad = Path(avoid_dir)
        try:
            if not ad.exists():
                drive_status = "missing"
            elif not ad.is_dir():
                drive_status = "not_a_dir"
            else:
                candidates: list[tuple[float, Path]] = []
                for ext in ("*.txt", "*.mp4"):
                    try:
                        for fp in ad.glob(ext):
                            try:
                                candidates.append((fp.stat().st_mtime, fp))
                            except OSError:
                                continue
                    except OSError:
                        continue
                candidates.sort(key=lambda pair: pair[0], reverse=True)
                candidates = candidates[:max_scan_files]
                drive_txt_read = 0
                drive_stories = 0
                for _, fp in candidates:
                    stem_title = _clean_title_stem(fp.stem)
                    _add_title(stem_title)
                    body = ""
                    if fp.suffix.lower() == ".txt" and drive_txt_read < 40:
                        drive_txt_read += 1
                        try:
                            with open(fp, "r", encoding="utf-8", errors="replace") as fh:
                                body = fh.read(2048)
                        except OSError:
                            body = ""
                    if _is_likely_story_entry(stem_title, body):
                        drive_stories += 1
                        _record_story_text(stem_title, body)
                drive_status = f"ok: {len(candidates)} scanned ({drive_stories} story)" if candidates else "empty"
        except OSError as exc:
            drive_status = f"error: {type(exc).__name__}"

    if EPISODES_DIR.exists():
        try:
            scripts = sorted(EPISODES_DIR.glob("*/script.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        except OSError:
            scripts = []
        for sp in scripts[:60]:
            try:
                data = json.loads(sp.read_text(encoding="utf-8"))
                is_story = data.get("category") == "RicksClips3000 Story" or sp.parent.name.startswith("demo-ricks")
                if not is_story:
                    continue
                t = str(data.get("title") or "")
                desc = str(data.get("description") or "")
                _add_title(t)
                extra_props: set[str] = set()
                w = ""
                st_path = sp.parent / "story.json"
                if st_path.exists():
                    st_data = json.loads(st_path.read_text(encoding="utf-8"))
                    w = str(st_data.get("world") or "")
                    for pr in st_data.get("props") or []:
                        if isinstance(pr, dict) and pr.get("kind") in VALID_PROPS:
                            extra_props.add(pr["kind"])
                _record_story_text(t, desc, extra_props=extra_props, world=w)
            except Exception:
                continue

    return {
        "titles": titles[:120],
        "story_texts": story_texts,
        "cooled_props": cooled_props,
        "cooled_nouns": cooled_nouns,
        "cooled_names": cooled_names,
        "cooled_worlds": set(cooled_worlds),
        "story_count": story_count,
        "drive_status": drive_status,
    }


def load_avoid_titles(avoid_dir: str = "") -> list[str]:
    """Backward-compatible wrapper returning deduplicated prior story titles."""
    return list(load_avoid_history(avoid_dir)["titles"])


def _available_props_for_history(cooled_props: set[str]) -> list[str]:
    pool = [p for p in VALID_PROPS if p not in cooled_props]
    # Keep a healthy creative palette even after many generated stories
    if len(pool) < 10:
        # Relax dynamic history props while still excluding the cold-start default clichés
        pool = [p for p in VALID_PROPS if p not in DEFAULT_COOLED_PROPS]
    return pool


def _resolve_target_archetype(mode: str) -> str:
    if mode in VALID_ARCHETYPES:
        return mode
    if mode in LEGACY_MODE_ALIASES:
        return LEGACY_MODE_ALIASES[mode]
    return ""


def _call_story_gemini(
    client,
    model: str,
    prompt: str,
    types_mod,
    schema,
    pace_sec: float,
    preferred_thinking: str = "MEDIUM",
):
    """Call Gemini with preferred thinking_level, safely falling back to LOW if unsupported."""
    try:
        return gbg.call_gemini(
            client,
            model,
            prompt,
            gbg.make_config(
                types_mod,
                response_mime_type="application/json",
                response_schema=schema,
                thinking_level=preferred_thinking,
            ),
            pace_sec=pace_sec,
            retries=2 if preferred_thinking != "LOW" else 7,
        )
    except Exception as exc:
        msg = str(exc).lower()
        if preferred_thinking != "LOW" and ("thinking" in msg or "invalid_argument" in msg or "400" in msg):
            print(f"[thinking fallback] {preferred_thinking} unsupported -> retrying with LOW", flush=True)
            return gbg.call_gemini(
                client,
                model,
                prompt,
                gbg.make_config(
                    types_mod,
                    response_mime_type="application/json",
                    response_schema=schema,
                    thinking_level="LOW",
                ),
                pace_sec=pace_sec,
            )
        raise


def score_pitch(
    pitch: StoryPitch,
    history: dict,
    available_props: set[str],
    preferred_world: str,
    forced_archetype: str,
) -> tuple[bool, float, list[str]]:
    """Score one Stage 1 pitch for novelty, cooldown compliance, and visual clarity."""
    reasons: list[str] = []
    cooled_props: set[str] = history["cooled_props"]
    cooled_nouns: set[str] = history["cooled_nouns"]
    cooled_names: set[str] = history["cooled_names"]
    cooled_worlds: set[str] = history["cooled_worlds"]
    prior_titles: list[str] = history["titles"]

    full_text = f"{pitch.title} {pitch.premise} {pitch.hook_line} {pitch.twist_reveal} {pitch.visual_peak_moment}"
    full_low = full_text.lower()
    pitch_tokens = set(_tokenize_words(full_text, min_len=3))
    title_tokens = set(_tokenize_words(pitch.title, min_len=4)) - GENERIC_STOPWORDS

    hard_reject = False
    score = float(pitch.curiosity_score) * 1.4 + float(pitch.visual_clarity_score) * 1.2

    # 1. Cooled-down props check
    bad_props = [p for p in pitch.hero_props if p in cooled_props]
    if bad_props:
        hard_reject = True
        reasons.append(f"cooled_prop:{','.join(bad_props)}")
        score -= 20.0 * len(bad_props)
    valid_fresh_props = [p for p in set(pitch.hero_props) if p in available_props]
    score += min(4.0, len(valid_fresh_props) * 1.0)

    # 2. Cooled-down nouns check (stronger on title/hook)
    title_bad_nouns = sorted(set(_tokenize_words(f"{pitch.title} {pitch.hook_line}", min_len=3)) & cooled_nouns)
    body_bad_nouns = sorted((pitch_tokens & cooled_nouns) - set(title_bad_nouns))
    if title_bad_nouns:
        hard_reject = True
        reasons.append(f"cooled_noun:{','.join(title_bad_nouns[:4])}")
        score -= 18.0 * len(title_bad_nouns)
    elif len(body_bad_nouns) >= 2:
        hard_reject = True
        reasons.append(f"cooled_body_nouns:{','.join(body_bad_nouns[:4])}")
        score -= 8.0 * len(body_bad_nouns)
    elif body_bad_nouns:
        score -= 5.0

    # 3. Title similarity check vs Drive/local history
    max_overlap = 0.0
    for pt in prior_titles:
        pt_toks = set(_tokenize_words(pt, min_len=4)) - GENERIC_STOPWORDS
        if not title_tokens or not pt_toks:
            continue
        ov = len(title_tokens & pt_toks) / max(1, min(len(title_tokens), len(pt_toks)))
        if ov > max_overlap:
            max_overlap = ov
    if max_overlap >= 0.45:
        hard_reject = True
        reasons.append(f"title_overlap:{max_overlap:.2f}")
        score -= 25.0 * max_overlap
    elif max_overlap >= 0.25:
        score -= 6.0 * max_overlap

    # 4. Cliché & closed-container geometry pattern check
    for pat, label in CLICHE_PATTERNS:
        if re.search(pat, full_low):
            hard_reject = True
            reasons.append(label)
            score -= 18.0

    # 5. Reused character names
    hit_names = sorted(pitch_tokens & cooled_names)
    if hit_names:
        score -= 4.0 * len(hit_names)
        reasons.append(f"reused_name:{','.join(hit_names[:3])}")

    # 6. World, archetype, stakes, and diagram diversity bonuses
    if preferred_world in VALID_WORLDS:
        if pitch.world == preferred_world:
            score += 4.0
        else:
            score -= 4.0
    elif pitch.world not in cooled_worlds:
        score += 3.0

    if forced_archetype and pitch.archetype == forced_archetype:
        score += 4.0
    if not pitch.needs_diagram:
        score += 1.5
    if not re.search(r"\b(gold|bet|wager|coin)\b", pitch.stakes_type.lower()):
        score += 1.5

    return (not hard_reject), score, reasons


def run_stage1_ideation(
    client,
    types_mod,
    model: str,
    mode: str,
    preferred_world: str,
    history: dict,
    available_props: list[str],
    pace_sec: float,
    idx: int,
) -> StoryPitch:
    """Stage 1: Brainstorm 5 wildly distinct pitches, filter cooldowns, pick the best."""
    rng = secrets.SystemRandom()
    forced_arch = _resolve_target_archetype(mode)

    all_domains = list(VALID_DOMAINS)
    rng.shuffle(all_domains)
    chosen_domains = all_domains[:5]

    if forced_arch:
        chosen_archetypes = [forced_arch] * 5
    else:
        arch_pool = list(VALID_ARCHETYPES)
        rng.shuffle(arch_pool)
        chosen_archetypes = arch_pool[:5]

    fresh_worlds = [w for w in VALID_WORLDS if w not in history["cooled_worlds"]] or list(VALID_WORLDS)
    if preferred_world in VALID_WORLDS:
        world_guide = f"All 5 pitches must use world='{preferred_world}'."
    else:
        rng.shuffle(fresh_worlds)
        world_guide = f"Spread the 5 pitches across at least 4 different worlds, prioritizing: {', '.join(fresh_worlds)}."

    props_csv = ", ".join(available_props)
    recent_titles = history["titles"][:20]
    titles_hint = "\n".join(f"- {t}" for t in recent_titles)

    last_rejection_summary = ""
    best_overall: tuple[float, StoryPitch] | None = None

    for attempt in range(1, 3):
        slots = "\n".join(
            f"  {k + 1}. domain='{chosen_domains[k]}' | archetype='{chosen_archetypes[k]}' "
            f"({ARCHETYPE_BLUEPRINTS[chosen_archetypes[k]]['summary']})"
            for k in range(5)
        )
        retry_note = f"\nRETRY ADJUSTMENT: Previous batch had overlap ({last_rejection_summary}). Pick completely fresh objects, professions, and twists!\n" if last_rejection_summary else ""

        prompt = (
            "You are the showrunner for a viral 3D animated storytelling Shorts channel.\n"
            f"Generate EXACTLY 5 radically different, unforgettable story pitches for Episode #{idx + 1}.\n"
            f"{retry_note}\n"
            "PITCH SLOTS (strictly 1 pitch per slot so all 5 feel like different genres):\n"
            f"{slots}\n\n"
            f"WORLD SPREAD: {world_guide}\n"
            f"RENDERABLE HERO PROPS (choose 2-4 props per pitch ONLY from this exact list):\n  {props_csv}\n\n"
            "PHYSICAL VISUAL CLARITY RULES (3D engine constraints):\n"
            "- All props are SOLID, opaque exteriors. Every key action must be clearly visible on the outside "
            "(carrying, placing on top, weighing on scales, ticking clock, handing a briefcase, opening/inspecting a pedestal, pointing at a signpost, ringing/tapping an anvil, pouring tea into a cup).\n"
            "- Keep plots concrete, human, clever, and cinematic — driven by bluffs, loopholes, incentives, illusions, timing, or human psychology.\n"
            "- Prefer stories that play out PURELY through characters and props on screen (`needs_diagram=false` on at least 4 of 5 pitches).\n"
            "- Vary the stakes (reputation, lease, trophy, freedom, secret, heirloom, deadline, job, pride) — NOT generic wagers.\n"
            "- Invent fresh ordinary character names (never reuse classic names from prior uploads).\n"
            "- Each pitch must be completely original and feel NOTHING like these recent uploads:\n"
            f"{titles_hint if titles_hint else '- (none yet)'}\n"
        )

        resp = _call_story_gemini(
            client,
            model,
            prompt,
            types_mod,
            StoryPitchList,
            pace_sec=pace_sec,
            preferred_thinking="MEDIUM",
        )
        parsed = resp.parsed or StoryPitchList.model_validate_json(resp.text)
        pitches = list(parsed.pitches[:5])
        if not pitches:
            continue

        avail_set = set(available_props)
        passed: list[tuple[float, StoryPitch]] = []
        rejected_reasons: list[str] = []
        for pitch in pitches:
            ok, sc, reasons = score_pitch(pitch, history, avail_set, preferred_world, forced_arch)
            if best_overall is None or sc > best_overall[0]:
                best_overall = (sc, pitch)
            if ok:
                passed.append((sc, pitch))
            else:
                rejected_reasons.extend(reasons)

        if passed:
            passed.sort(key=lambda x: x[0], reverse=True)
            chosen = passed[0][1]
            print(
                f"  [stage 1] picked '{chosen.title}' | domain={chosen.domain} | "
                f"archetype={chosen.archetype} | world={chosen.world} | props={list(chosen.hero_props)} "
                f"({len(passed)}/{len(pitches)} pitches passed cooldown)",
                flush=True,
            )
            return chosen

        last_rejection_summary = ", ".join(sorted(set(rejected_reasons))[:6])
        print(f"  [stage 1 retry {attempt}/2] all pitches overlapped cooldown ({last_rejection_summary})", flush=True)
        # Rotate domains and archetypes fresh on retry
        rng.shuffle(all_domains)
        chosen_domains = all_domains[:5]
        if not forced_arch:
            arch_pool = list(VALID_ARCHETYPES)
            rng.shuffle(arch_pool)
            chosen_archetypes = arch_pool[:5]

    if best_overall is not None:
        _, fallback_pitch = best_overall
        # Scrub any accidentally included cooled prop before Stage 2
        clean_props = [p for p in fallback_pitch.hero_props if p not in history["cooled_props"]]
        if not clean_props:
            clean_props = available_props[:2]
        print(
            f"  [stage 1 fallback] warning: no pitch cleared every cooldown; using highest-scoring '{fallback_pitch.title}' with safe props {clean_props}",
            flush=True,
        )
        return fallback_pitch.model_copy(update={"hero_props": clean_props[:4]})

    raise RuntimeError("Stage 1 ideation failed to produce any usable story pitch.")


def pick_fresh_seed(mode: str, preferred_world: str, history: dict, used_seeds: set[str]) -> dict[str, str]:
    rng = secrets.SystemRandom()
    forced_arch = _resolve_target_archetype(mode)
    pool = [s for s in STORY_SEED_BANK if s["seed"] not in used_seeds] or list(STORY_SEED_BANK)
    if forced_arch:
        mp = [s for s in pool if s["archetype"] == forced_arch]
        if mp:
            pool = mp
    if preferred_world in VALID_WORLDS:
        wp = [s for s in pool if s["world"] == preferred_world]
        if wp:
            pool = wp

    scored = []
    for s in pool:
        s_props = _extract_props_from_text(s["seed"])
        s_nouns = _extract_nouns_from_text(s["seed"])
        prop_ov = len(s_props & history["cooled_props"])
        noun_ov = len(s_nouns & history["cooled_nouns"])
        world_pen = 1 if s["world"] in history["cooled_worlds"] else 0
        scored.append((prop_ov * 4 + noun_ov * 2 + world_pen, rng.random(), s))
    scored.sort(key=lambda x: (x[0], x[1]))
    chosen = dict(scored[0][2])
    used_seeds.add(chosen["seed"])
    return chosen


def _seed_to_pitch(seed: dict[str, str], available_props: list[str]) -> StoryPitch:
    props = [p for p in _extract_props_from_text(seed["seed"]) if p in available_props]
    if not props:
        props = available_props[:2]
    return StoryPitch(
        pitch_id="seed",
        title=seed["seed"][:72].rstrip(". "),
        domain=seed["domain"],  # type: ignore[arg-type]
        archetype=seed["archetype"],  # type: ignore[arg-type]
        world=seed["world"],  # type: ignore[arg-type]
        era="classic",
        premise=seed["seed"],
        hook_line=seed["seed"].split(",")[0][:75],
        twist_reveal="Reveal the clever trick embedded in the premise.",
        hero_props=props[:4],  # type: ignore[arg-type]
        stakes_type="reputation",
        visual_peak_moment="Clear close-up interaction with the hero props.",
        novelty_note="Curated diverse seed bank",
        needs_diagram=False,
        curiosity_score=8,
        visual_clarity_score=9,
    )


def _update_history_after_story(history: dict, info: dict, pitch: StoryPitch | None, cast_names: dict[str, str]) -> None:
    """Update live cooldown state so multi-story batches stay completely distinct."""
    history["titles"].insert(0, info["title"])
    history["cooled_worlds"].add(info["world"])
    if pitch:
        for pr in pitch.hero_props:
            history["cooled_props"].add(pr)
        history["cooled_nouns"].update(_extract_nouns_from_text(f"{pitch.title} {pitch.premise}"))
    for pr in info.get("prop_kinds", []):
        history["cooled_props"].add(pr)
    for nm in cast_names.values():
        history["cooled_names"].add(nm.lower())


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
    avoid_history: dict | None = None,
    used_seeds: set[str] | None = None,
    use_seed_bank: bool = False,
) -> dict:
    rng = secrets.SystemRandom()
    history = avoid_history if avoid_history is not None else {
        "titles": [],
        "story_texts": [],
        "cooled_props": set(DEFAULT_COOLED_PROPS),
        "cooled_nouns": set(DEFAULT_COOLED_NOUNS),
        "cooled_names": set(DEFAULT_COOLED_NAMES),
        "cooled_worlds": set(),
        "story_count": 0,
        "drive_status": "none",
    }
    seed_set = used_seeds if used_seeds is not None else set()

    # Honor explicit user topics without auto-cooldown filtering
    is_custom_topic = bool(topic.strip())
    available_props = list(VALID_PROPS) if is_custom_topic else _available_props_for_history(history["cooled_props"])
    cooldown_props_active = None if is_custom_topic else history["cooled_props"]
    cooldown_nouns_active = None if is_custom_topic else (history["cooled_nouns"] | DEFAULT_COOLED_NOUNS)

    chosen_pitch: StoryPitch | None = None
    if is_custom_topic:
        forced_arch = _resolve_target_archetype(mode) or rng.choice(VALID_ARCHETYPES)
        effective_world = preferred_world if preferred_world in VALID_WORLDS else "auto"
        expect_diagram = None
    elif use_seed_bank:
        chosen_seed = pick_fresh_seed(mode, preferred_world, history, seed_set)
        chosen_pitch = _seed_to_pitch(chosen_seed, available_props)
        forced_arch = chosen_pitch.archetype
        effective_world = chosen_pitch.world
        expect_diagram = chosen_pitch.needs_diagram
    else:
        chosen_pitch = run_stage1_ideation(
            client=client,
            types_mod=types_mod,
            model=model,
            mode=mode,
            preferred_world=preferred_world,
            history=history,
            available_props=available_props,
            pace_sec=pace_sec,
            idx=idx,
        )
        forced_arch = chosen_pitch.archetype
        effective_world = chosen_pitch.world
        expect_diagram = chosen_pitch.needs_diagram

    bp = ARCHETYPE_BLUEPRINTS[forced_arch]
    # Fresh character names avoiding cooled names
    fresh_heroes = [n for n in HERO_NAME_POOL if n.lower() not in history["cooled_names"]] or HERO_NAME_POOL
    hero_name = rng.choice(fresh_heroes)
    fresh_rivals = [n for n in RIVAL_NAME_POOL if n.lower() not in history["cooled_names"] and n != hero_name] or [n for n in RIVAL_NAME_POOL if n != hero_name]
    rival_name = rng.choice(fresh_rivals)
    char_names = {"hero": hero_name, "doubter": rival_name}

    pal_hero, pal_rival, pal_crowd = rng.choice(WARDROBE_PALETTES)
    hat_opts = rng.sample(["none", "cap", "beret", "boonie", "pith", "nonla"], 3)

    if is_custom_topic:
        premise_block = (
            f"USER-REQUESTED PREMISE (follow faithfully): {topic.strip()}\n"
            f"- Archetype rhythm: '{forced_arch}' ({bp['summary']})\n"
            f"- Fresh character names: hero='{hero_name}', doubter='{rival_name}'\n"
        )
        props_csv = ", ".join(VALID_PROPS)
    else:
        assert chosen_pitch is not None
        premise_block = (
            f"LOCKED WINNING PITCH (direct this EXACT concept — do NOT substitute a different premise!):\n"
            f"- Title angle: {chosen_pitch.title}\n"
            f"- Domain: {chosen_pitch.domain} | Archetype: {chosen_pitch.archetype} | Era: {chosen_pitch.era}\n"
            f"- Premise: {chosen_pitch.premise}\n"
            f"- Opening hook direction: {chosen_pitch.hook_line}\n"
            f"- Twist/reveal: {chosen_pitch.twist_reveal}\n"
            f"- Visual peak moment: {chosen_pitch.visual_peak_moment}\n"
            f"- Stakes: {chosen_pitch.stakes_type}\n"
            f"- Required hero props: {', '.join(chosen_pitch.hero_props)}\n"
            f"- Character names: hero='{hero_name}', doubter='{rival_name}'\n"
            f"- Diagram allowed: {'YES (only if clean and accurate)' if chosen_pitch.needs_diagram else 'NO — set diagram.show=false on EVERY shot and tell the reveal purely with 3D props & camera moves!'}\n"
        )
        # Ensure winning pitch props are allowed in the prompt
        prompt_props = sorted(set(available_props) | set(chosen_pitch.hero_props))
        props_csv = ", ".join(prompt_props)

    world_rule = (
        f"Set primary_world='{effective_world}' (use purposeful lighting shifts matching actual VO time-of-day: 'day'/'bright' for sun/noon, 'golden'/'sunset' for dusk, 'night' for midnight, 'storm' for rain/fog)."
        if effective_world in VALID_WORLDS
        else "Pick the BEST matching world from town_street, desert_rail, harbor_dock, forest_camp, city_rooftop, workshop_lab and match lighting mood strictly to VO time-of-day."
    )
    cams_csv = ", ".join(VALID_CAM_PRESETS)

    prompt = (
        "You are directing a razor-sharp 9:16 3D Animated Story Short (42-52s, ~140-175 spoken words, 8-10 lines).\n"
        f"{premise_block}\n"
        "NARRATIVE RHYTHM FOR THIS ARCHETYPE (do NOT fall back to generic wager/mock templates!):\n"
        f"- Beat arc: {bp['beats']}\n"
        f"- Pivot guidance: {bp['pivot_style']}\n"
        f"- Ending guidance: {bp['end_style']}\n"
        "- Present tense, lean punchy verbs, contractions, zero stacked adjectives, zero 'subscribe/follow' calls.\n"
        "- Open mid-action on line 1 (<=14 words, no intro, no 'Hey guys').\n"
        "- Only switch `speaker` to `'hero'` or `'doubter'` when a crisp 4-10 word spoken line genuinely punches harder than narration.\n"
        "- Exact title-to-prop consistency: the hero object in `title` must be named in the script and spawned in `props[]`.\n"
        "- Zero repeated long words inside the same line.\n\n"
        "LITERAL VO-TO-VISUAL BINDING RULES (CRITICAL — EVERY FRAME MUST MATCH THE SPOKEN LINE!):\n"
        "1. **ONLY spawn props needed for this story (2-7 props)** from this exact list:\n"
        f"   PROPS: {props_csv}\n"
        "   Never spawn decorative filler mugs/lanterns/crates that confuse what the camera points at.\n"
        "2. **NO duplicate hero props:** Do NOT set a character's starting `hold_prop` to a prop kind that is already sitting in `props[]` in the opening world — start `hold_prop='none'` and switch it ONLY on the exact `pick_up` / `drop` / `slam_onto` beat!\n"
        "3. **Speaker & subject framing:** Whenever a line's `speaker` is `hero` or `doubter`, `cam_target` (or `cam_to_target` in a two-shot) MUST frame that speaker. Whenever VO centers on one named character acting, frame that character!\n"
        "4. **Carry/grab/verb honesty:** If VO says someone grabs/steals/carries/walks off with an item, give them `action='pick_up'` and `hold_prop=<kind>` in THAT shot — never walk away empty-handed! Set `on_prop='<support_id>'` whenever one prop rests flat ON another (same world, zero cycles).\n"
        "5. **Solid-exterior geometry truth:** `barrel`, `crate`, `chest`, and `sack` are solid closed exteriors with NO open water interior or visible inside contents. Never narrate anything floating inside them, spilling out, or hidden dirt beneath them.\n"
        "6. **Time-of-day lighting match:** Never put 'hot sun'/'noon' on `sunset`/`night`/`storm`, and never put 'midnight'/'darkness' on `day`/`bright`.\n"
        "7. **Effects & diagrams:** Use `prop_effect='steam'` only on `teapot`/`flask`/`cup`/`ice_block`, and `'melt'` only on `ice_block`. Keep `diagram.show=false` unless explicitly allowed above; if `style='compare'`, supply **strictly 2 short labels** (<=14 chars each).\n"
        "8. **Exact `at_word` sync:** Every non-empty `beats[].at_word` and `sfx_cues[].at_word` MUST be a single word (>=3 chars) copied verbatim from THAT line's `vo`!\n"
        "9. **Same-world references:** Every `cam_prop_target`, `action_target`, `face_at`, `point_at`, and `prop_effect_id` must belong to THAT shot's `world`.\n\n"
        "DIRECTOR V2 VISUAL BEATS & CAMERA CHOREOGRAPHY:\n"
        f"- {world_rule}\n"
        f"- CAM PRESETS: {cams_csv}\n"
        "- Give each shot 1-3 `beats[]` with varied camera angles (`establish_crane`, `ecu_prop`, `ots_prop`, `ots_actor`, `ecu_face`, `two_shot`, `orbit_reveal`, `low_dutch`, `top_down`, `wide_pullback`). Keep `shake=0.0` except 0.25-0.45 on literal physical slams/smashes; NEVER combine `dolly_zoom` + `flash` + `shake`.\n"
        "- Add 0-2 crisp `sfx_cues` per shot synced to `at_word`.\n"
        f"- CAST WARDROBE (distinct fresh palettes — do NOT reuse green-vest/yellow-hat defaults):\n"
        f"  * `hero` ({hero_name}): jacket='{pal_hero[0]}', jacket2='{pal_hero[1]}', hat='{hat_opts[0]}'\n"
        f"  * `doubter` ({rival_name}): jacket='{pal_rival[0]}', jacket2='{pal_rival[1]}', hat='{hat_opts[1]}'\n"
        f"  * `crowd1`: jacket='{pal_crowd[0]}', jacket2='{pal_crowd[1]}', hat='{hat_opts[2]}'\n"
        "  Space actors cleanly across `start_x` [-3.5, 3.5], `start_z` [-2.5, 2.5]; vary glasses/moust/patterns naturally.\n"
        "- Keep `cards` to 1-3 ultra-short ALL CAPS stamps (<=20 chars).\n"
    )

    feedback = ""
    last_err = None
    for attempt in range(1, 3):
        full_prompt = prompt if not feedback else f"{prompt}\n\nFIX VALIDATION/SYNC ERROR:\n{feedback}"
        resp = _call_story_gemini(
            client,
            model,
            full_prompt,
            types_mod,
            StoryEpisodeBundle,
            pace_sec=pace_sec,
            preferred_thinking="LOW",
        )
        bundle = resp.parsed or StoryEpisodeBundle.model_validate_json(resp.text)
        try:
            script_obj, cards_obj, story_obj = build_story_files(
                bundle,
                strict_lint=(attempt == 1),
                cooldown_props=cooldown_props_active,
                cooldown_nouns=cooldown_nouns_active,
                expect_diagram=expect_diagram,
                character_names=char_names,
            )
            slug = gbg.make_unique_slug(date_prefix, bundle.slug_hint or "story", used_slugs)
            ep_dir = EPISODES_DIR / slug
            ep_dir.mkdir(parents=True, exist_ok=True)
            (ep_dir / "script.json").write_text(json.dumps(script_obj, indent=2, ensure_ascii=False), encoding="utf-8")
            (ep_dir / "cards.json").write_text(json.dumps(cards_obj, indent=2, ensure_ascii=False), encoding="utf-8")
            (ep_dir / "story.json").write_text(json.dumps(story_obj, indent=2, ensure_ascii=False), encoding="utf-8")
            subprocess.run([sys.executable, str(VALIDATE_SCRIPT), "--episode", slug], check=True)
            wc = sum(len(l["vo"].split()) for l in script_obj["lines"])
            n_beats = sum(len(s.get("beats") or []) for s in story_obj["shots"])
            prop_kinds = sorted({p["kind"] for p in story_obj["props"]})
            has_diag = any("diagram" in s or any("diagram" in b for b in s.get("beats") or []) for s in story_obj["shots"])
            info = {
                "slug": slug,
                "title": script_obj["title"],
                "world": story_obj["world"],
                "domain": chosen_pitch.domain if chosen_pitch else "custom",
                "archetype": forced_arch,
                "diagram": has_diag,
                "words": wc,
                "props": len(story_obj["props"]),
                "prop_kinds": prop_kinds,
                "beats": n_beats,
                "est_seconds": round(wc / 2.85, 1),
            }
            if avoid_history is not None:
                _update_history_after_story(avoid_history, info, chosen_pitch, char_names)
            return info
        except Exception as exc:
            last_err = exc
            feedback = str(exc)
            print(f"[story retry {attempt}/2] {feedback}", flush=True)

    raise RuntimeError(f"Failed generating valid story: {last_err}")


def main() -> None:
    mode_choices = ["auto", *VALID_ARCHETYPES, *LEGACY_MODE_ALIASES.keys()]
    ap = argparse.ArgumentParser(description="Generate RicksClips3000-style Director v2 3D story Shorts via Gemini API")
    ap.add_argument("--api-key", default="")
    ap.add_argument("--model", default=gbg.DEFAULT_MODEL)
    ap.add_argument("--count", type=int, default=1)
    ap.add_argument("--topic", default="", help="Optional custom story premise")
    ap.add_argument("--mode", default="auto", choices=mode_choices)
    ap.add_argument("--world", default="auto", choices=["auto", *VALID_WORLDS])
    ap.add_argument("--manifest", default="")
    ap.add_argument("--avoid-dir", default="", help="Optional folder (e.g. Google Drive output dir) scanned for prior titles/descriptions/props")
    ap.add_argument("--use-seed-bank", action="store_true", help="Use curated diverse seed bank instead of 2-stage free ideation")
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

    history = load_avoid_history(args.avoid_dir)
    print(
        f"Cooldown history: drive={history['drive_status']} | titles={len(history['titles'])} | "
        f"stories={history['story_count']} | cooled_props={sorted(history['cooled_props'])} | "
        f"cooled_worlds={sorted(history['cooled_worlds'])}",
        flush=True,
    )
    print(f"Generating {count} Director v2 story Short(s) via Gemini ({args.model})...", flush=True)
    used_slugs: set[str] = set()
    used_seeds: set[str] = set()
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
            avoid_history=history,
            used_seeds=used_seeds,
            use_seed_bank=args.use_seed_bank,
        )
        generated.append(info)
        print(
            f"  -> [{i + 1}/{count}] {info['title']} | {info['domain']}/{info['archetype']} | "
            f"world={info['world']} | props={info['props']} | beats={info['beats']} | "
            f"diagram={info['diagram']} (~{info['est_seconds']}s) -> {info['slug']}",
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
