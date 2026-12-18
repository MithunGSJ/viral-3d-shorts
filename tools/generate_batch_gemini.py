"""Generate validated 3D Animated Short episodes using Google Gemini API + live trends.

Workflow:
1. Pull live candidate stories across 5 consumer categories via tools/fetch_trends.py
   (or accept explicit --topics).
2. Call Gemini with Google Search grounding (with safe fallback) to select & fact-check
   stories across non-overlapping high-view YouTube Shorts categories.
3. Structure each story into strict script.json, cards.json, and storyboard.json using
   Gemini Structured Outputs (no Optional/default JSON Schema quirks), sanitize
   coordinates/enums for engine/episode.js, and validate every episode via
   tools/validate_episode.py.

Usage:
    python tools/generate_batch_gemini.py --count 5 --geo US --manifest /tmp/api_batch.json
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
VALIDATE_SCRIPT = TOOLS_DIR / "validate_episode.py"

sys.path.insert(0, str(TOOLS_DIR))
import fetch_trends  # noqa: E402

DEFAULT_MODEL = "gemini-3.5-flash-lite"
FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-helium", "gemini-3.8-flash", "gemini-flash-lite-latest"]
_STICKY_MODEL: str | None = None

CATEGORIES_5 = [
    "Money & Consumer Alerts",
    "Food Safety & Household Recalls",
    "Health, Medicine & Science",
    "Consumer Tech & Prices",
    "Scams, Privacy & Everyday",
]

VALID_SETS = ("office", "home")
VALID_LOOKS = ("cinematic", "bright", "dusk")
VALID_PRESETS = (
    "establish",
    "hero_push",
    "reaction",
    "two_shot",
    "ots_screen",
    "ots_board",
    "whip_pan",
    "dolly_zoom",
    "wide_outro",
)
VALID_POSES = ("idle", "talk", "point", "shrug", "panic", "wave", "laugh", "type", "facepalm")
VALID_MOODS = (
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
DEFAULT_CAST_COORDS = [
    (0.9, -21.0, -0.32),
    (-0.9, -21.0, 0.35),
    (2.35, -21.3, -0.42),
]


# ---------- Pydantic Schemas (zero Optional/default fields for strict Gemini schema compatibility) ----------
class TopicBrief(BaseModel):
    category: str = Field(description="Consumer category name")
    topic_headline: str = Field(description="Concise factual headline (<= 90 chars)")
    slug_hint: str = Field(description="3-5 lowercase hyphenated keywords for folder name")
    verified_facts: list[str] = Field(description="4-6 specific verified facts, numbers, codes, or dates")
    practical_action: str = Field(description="What an everyday consumer should do or check")
    source_name: str = Field(description="Publisher or official agency name")
    source_url: str = Field(description="Direct factual source URL or top-level domain")


class TopicBriefList(BaseModel):
    topics: list[TopicBrief]


class ScriptLine(BaseModel):
    id: str = Field(description="Short snake_case id like hook, ctx, mock, reply, twist, analogy, action, loop")
    vo: str = Field(description="Spoken English voiceover sentence(s)")


class CardItem(BaseModel):
    text: str = Field(description="Short ALL CAPS punchy stat/callout <= 34 chars")
    from_line: str = Field(description="Matching script line id where card appears")
    to_line: str = Field(description="Matching later script line id or 'end'")
    color: str = Field(description="High-contrast #RRGGBB hex like #ef4444, #facc15, #38bdf8, #22c55e")


class BoardSpec(BaseModel):
    badge: str = Field(description="Short uppercase badge <= 26 chars")
    title: str = Field(description="Short headline <= 48 chars")
    stat: str = Field(description="Big hero number or alert <= 14 chars")
    subtitle: str = Field(description="Short subline <= 44 chars")
    accent: str = Field(description="Accent #RRGGBB hex color")


class CastMember(BaseModel):
    id: str = Field(description="Short identifier: host, skeptic, or guest")
    jacket: str = Field(description="Primary torso #RRGGBB hex")
    jacket2: str = Field(description="Darker shade #RRGGBB hex")
    pattern_kind: Literal["none", "vest", "stripes", "hstripes", "pinstripe", "plaid", "dots", "zigzag"]
    pattern_color: str = Field(description="Pattern secondary #RRGGBB hex, or empty string")
    details: list[Literal["hoodie", "polo", "tie", "bow", "vestBtn", "hanky", "buttons", "pocket", "strings", "zip", "belt", "collar"]]
    hat: Literal["none", "cap", "nonla", "boonie", "beret", "pith"]
    hat_col: str = Field(description="Hat #RRGGBB hex, or empty string")
    cap_back: bool
    moust: bool
    glasses: bool
    tie_col: str = Field(description="Tie #RRGGBB hex if details uses tie/bow, else empty string")
    hanky_col: str = Field(description="Hanky #RRGGBB hex if details uses hanky, else empty string")
    collar_col: str = Field(description="Collar #RRGGBB hex if details uses polo/collar, else empty string")
    logo_col: str = Field(description="Chest logo #RRGGBB hex if details uses polo, else empty string")


class ShotActorState(BaseModel):
    actor_id: str
    pose: Literal["idle", "talk", "point", "shrug", "panic", "wave", "laugh", "type", "facepalm"]
    mood: Literal["calm", "talk", "wide", "shout", "listen", "serious", "serioust", "laugh", "smug", "smugt", "flat", "pale", "palet", "squint", "grin"]
    lip_sync: bool
    bubble: Literal["none", "!", "?"]
    stand_by_board: bool


class ShotSpec(BaseModel):
    line_id: str = Field(description="Exact line id from lines")
    preset: Literal["establish", "hero_push", "reaction", "two_shot", "ots_screen", "ots_board", "whip_pan", "dolly_zoom", "wide_outro"]
    target: str = Field(description="Primary actor_id to frame")
    to_target: str = Field(description="Secondary actor_id for two-person shots, or empty string")
    update_board: bool = Field(description="True only when this shot updates the whiteboard text")
    board: BoardSpec
    actor_states: list[ShotActorState]


class EpisodeBundle(BaseModel):
    title: str = Field(description="Punchy YouTube Shorts title <= 90 characters")
    description: str = Field(description="2-3 sentence summary + action + Source + #Shorts hashtags")
    topic: str = Field(description="Concise topic name")
    lines: list[ScriptLine] = Field(description="7-8 lines covering hook, ctx, mock, reply, twist, analogy, action, loop")
    cards: list[CardItem] = Field(description="3-4 punchy top callout cards")
    set_name: Literal["office", "home"]
    look: Literal["cinematic", "bright", "dusk"]
    default_board: BoardSpec
    cast: list[CastMember] = Field(description="3 visually distinct characters")
    shots: list[ShotSpec] = Field(description="One shot matching each line_id in script order")


# ---------- Helpers ----------
def load_api_key(cli_key: str) -> str:
    key = (cli_key or os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or "").strip()
    if not key:
        raise SystemExit(
            "Missing GEMINI_API_KEY. Add it to Colab Secrets as GEMINI_API_KEY or pass --api-key."
        )
    return key


def normalize_hex(val: str | None, fallback: str = "#ef4444") -> str:
    if isinstance(val, str):
        m = re.match(r"^#?[0-9a-fA-F]{6}$", val.strip())
        if m:
            raw = val.strip()
            return raw if raw.startswith("#") else f"#{raw}"
    return fallback


def truncate_title(title: str, limit: int = 92) -> str:
    t = re.sub(r"\s*#Shorts\b", "", (title or ""), flags=re.IGNORECASE)
    t = re.sub(r"\s+", " ", t).strip()
    if len(t) <= limit:
        return t
    cut = t[:limit].rsplit(" ", 1)[0].rstrip(" .,:;-")
    return cut if len(cut) >= 20 else t[:limit].strip()


def make_unique_slug(date_prefix: str, hint: str, used: set[str]) -> str:
    clean = re.sub(r"[^a-z0-9]+", "-", (hint or "daily-short").lower()).strip("-")
    parts = [p for p in clean.split("-") if p][:5]
    base = f"{date_prefix}-{'-'.join(parts) or 'story'}"
    slug = base
    n = 2
    while slug in used or (EPISODES_DIR / slug).exists():
        slug = f"{base}-{n}"
        n += 1
    used.add(slug)
    return slug


def collect_trends_text(geo: str, limit: int = 60) -> str:
    results: list[dict] = []
    results.extend(fetch_trends.from_google_trends(geo, 10))
    for cat, query in fetch_trends.CONSUMER_CATEGORY_QUERIES:
        results.extend(fetch_trends.from_google_news(cat, query, 6))
    results.extend(fetch_trends.from_hacker_news(8))
    results.extend(fetch_trends.from_wikipedia_most_read(8))
    results = results[:limit]

    lines: list[str] = []
    current_cat = None
    for item in results:
        if "error" in item:
            continue
        cat = item.get("category", "General")
        if cat != current_cat:
            lines.append(f"\n[{cat}]")
            current_cat = cat
        detail = f" ({item['detail']})" if item.get("detail") else ""
        raw_url = item.get("url") or ""
        url = f" -> {raw_url}" if raw_url and len(raw_url) <= 110 else ""
        lines.append(f"- [{item.get('source', '')}] {item.get('title', '')}{detail}{url}")
    return "\n".join(lines).strip()


def make_config(types_mod, *, tools=None, response_mime_type=None, response_schema=None, thinking_level=None):
    """Build GenerateContentConfig compatible with Gemini 3.5+ (no custom temperature)."""
    kwargs: dict = {}
    if tools:
        kwargs["tools"] = tools
    if response_mime_type:
        kwargs["response_mime_type"] = response_mime_type
    if response_schema is not None:
        kwargs["response_schema"] = response_schema
    if thinking_level and hasattr(types_mod, "ThinkingConfig"):
        try:
            kwargs["thinking_config"] = types_mod.ThinkingConfig(thinking_level=thinking_level)
        except Exception:
            pass
    return types_mod.GenerateContentConfig(**kwargs)


def call_gemini(client, model: str, contents: str, config, pace_sec: float = 4.2, retries: int = 7):
    global _STICKY_MODEL
    last_exc: Exception | None = None
    start_model = _STICKY_MODEL or model
    candidates = [start_model] + [m for m in FALLBACK_MODELS if m != start_model]
    cur_model = start_model
    for attempt in range(1, retries + 1):
        try:
            resp = client.models.generate_content(model=cur_model, contents=contents, config=config)
            _STICKY_MODEL = cur_model
            if pace_sec > 0:
                time.sleep(pace_sec)
            return resp
        except Exception as exc:
            last_exc = exc
            msg = str(exc)
            if ("404" in msg or "no longer available" in msg.lower() or "NOT_FOUND" in msg) and len(candidates) > 1:
                candidates = [m for m in candidates if m != cur_model]
                if candidates:
                    print(f"[gemini model fallback] {cur_model} unavailable -> switching to {candidates[0]}", flush=True)
                    cur_model = candidates[0]
                    continue
            if ("503" in msg or "UNAVAILABLE" in msg or "high demand" in msg.lower()) and len(candidates) > 1:
                nxt = next((m for m in candidates if m != cur_model), None)
                if nxt:
                    print(f"[gemini busy fallback] {cur_model} overloaded (503) -> trying {nxt}", flush=True)
                    candidates = [m for m in candidates if m != cur_model] + [cur_model]
                    cur_model = nxt
                    time.sleep(2)
                    continue
            wait_s = min(60, 6 * (2 ** (attempt - 1)))
            if attempt < retries:
                print(f"[gemini retry {attempt}/{retries}] {msg[:180]} -> sleeping {wait_s}s", flush=True)
                time.sleep(wait_s)
    raise RuntimeError(f"Gemini API call failed after {retries} attempts: {last_exc}")


def research_topics(
    client,
    types_mod,
    model: str,
    geo: str,
    count: int,
    today_str: str,
    custom_topics: list[str],
    pace_sec: float,
) -> list[TopicBrief]:
    trends_text = collect_trends_text(geo=geo, limit=60) if not custom_topics else ""

    if custom_topics:
        count = min(count, len(custom_topics))
        topic_req = "\n".join(f"- {t}" for t in custom_topics[:count])
        research_prompt = (
            f"Today's date is {today_str}.\n"
            f"Research and fact-check these {count} topic(s) using Google Search so every claim, date, number, recall code, dollar figure, and source URL is accurate and current:\n"
            f"{topic_req}\n\n"
            "For each topic, assign the best-fitting consumer YouTube Shorts category, write 5 concrete verified facts, a practical viewer takeaway, and the publisher/official source name + URL."
        )
    else:
        cats_req = "\n".join(f"{i+1}. {c}" for i, c in enumerate(CATEGORIES_5[:count]))
        research_prompt = (
            f"Today's date is {today_str} (region focus: {geo}).\n"
            f"You are selecting {count} major consumer-relevant viral/trending news stories for high-view YouTube Shorts, strictly 1 story per distinct category:\n"
            f"{cats_req}\n\n"
            "Prioritize urgent, distinct stories where everyday viewers immediately think 'I need to check this or warn my family/friends':\n"
            "- Category 1 (Money): bank rules, card fees, settlement payouts/deadlines, utility/tax alerts (NOT data breaches).\n"
            "- Category 2 (Food & Household Recalls): FDA/USDA/CPSC recalls with brand/lot/date/state details.\n"
            "- Category 3 (Health & Science): viral medical/nutrition studies, drug safety warnings, sleep/longevity.\n"
            "- Category 4 (Consumer Tech & Prices): phone/OS/AI pricing, gadget flaws, major consumer outages (NOT generic corporate breaches).\n"
            "- Category 5 (Scams, Privacy & Everyday): data breaches, phishing/phone scams, airline/travel consumer rules.\n\n"
            "Here are today's live feed candidates:\n"
            f"{trends_text}\n\n"
            "Use Google Search to fact-check each selected story right now. Verify exact organization/brand names, dates, numbers, codes/thresholds, consumer impact, and an authoritative source URL. Output clear numbered research dossiers."
        )

    print(f"Step 1/3: Researching & fact-checking {count} trending stories via Gemini ({model})...", flush=True)
    dossier_text = ""
    try:
        research_resp = call_gemini(
            client,
            model,
            research_prompt,
            make_config(
                types_mod,
                tools=[types_mod.Tool(google_search=types_mod.GoogleSearch())],
                thinking_level="LOW",
            ),
            pace_sec=pace_sec,
            retries=1,
        )
        dossier_text = (research_resp.text or "").strip()
    except Exception as exc:
        print(f"Google Search grounding unavailable/quota-limited ({str(exc)[:140]}); using live RSS/news feeds directly...", flush=True)
        fallback_prompt = (
            research_prompt
            + "\n\nIMPORTANT GROUNDING RULE (search tool disabled): Stick strictly to facts, numbers, dates, and sources explicitly present in the live feed headlines/snippets/details above (or universally established background context for custom topics), and NEVER invent specific dollar figures, lot numbers, or URLs not supported by the feed data."
        )
        research_resp = call_gemini(
            client,
            model,
            fallback_prompt,
            make_config(types_mod, thinking_level="LOW"),
            pace_sec=pace_sec,
        )
        dossier_text = (research_resp.text or "").strip()

    if not dossier_text:
        raise RuntimeError("Gemini returned empty research dossier")

    struct_prompt = (
        f"Convert these researched stories into exactly {count} distinct TopicBrief objects. "
        "Keep categories non-overlapping, verified_facts concrete and accurate, and source_url real.\n\n"
        f"{dossier_text}"
    )
    print("Step 2/3: Structuring verified topic briefs...", flush=True)
    briefs_resp = call_gemini(
        client,
        model,
        struct_prompt,
        make_config(
            types_mod,
            response_mime_type="application/json",
            response_schema=TopicBriefList,
            thinking_level="MINIMAL",
        ),
        pace_sec=pace_sec,
    )
    parsed = briefs_resp.parsed or TopicBriefList.model_validate_json(briefs_resp.text)
    return parsed.topics[:count]


def build_episode_json(
    brief: TopicBrief,
    bundle: EpisodeBundle,
    episode_index: int,
) -> tuple[dict, list[dict], dict]:
    """Convert Gemini EpisodeBundle into sanitized script.json, cards.json, storyboard.json."""
    clean_lines: list[dict] = []
    seen_ids: set[str] = set()
    total_words = 0
    for idx, line in enumerate(bundle.lines):
        lid = re.sub(r"[^a-z0-9_]", "", (line.id or f"line_{idx}").lower()) or f"line_{idx}"
        if lid in seen_ids:
            lid = f"{lid}_{idx}"
        seen_ids.add(lid)
        vo = re.sub(r"\s+", " ", (line.vo or "").strip())
        if not vo:
            continue
        words = len(vo.split())
        if total_words + words > 345 and len(clean_lines) >= 4:
            break
        clean_lines.append({"id": lid, "vo": vo})
        total_words += words

    if len(clean_lines) < 2:
        raise ValueError("Generated script has fewer than 2 spoken lines")

    valid_line_ids = [l["id"] for l in clean_lines]
    valid_line_set = set(valid_line_ids)

    desc = (bundle.description or "").strip()
    if brief.source_name and brief.source_name.lower() not in desc.lower():
        desc = f"{desc}\n\nSource: {brief.source_name}"
    if "#Shorts" not in desc:
        desc = f"{desc}\n\n#Shorts #ConsumerAlert #3DAnimation"

    script_obj = {
        "title": truncate_title(bundle.title or brief.topic_headline, 92),
        "description": desc,
        "category": brief.category,
        "topic": truncate_title(bundle.topic or brief.topic_headline, 95),
        "sourceUrl": brief.source_url,
        "lines": clean_lines,
    }

    clean_cards: list[dict] = []
    for c in bundle.cards[:4]:
        from_id = c.from_line if c.from_line in valid_line_set else valid_line_ids[0]
        to_id = c.to_line if (c.to_line == "end" or c.to_line in valid_line_set) else "end"
        txt = re.sub(r"\s+", " ", (c.text or "").strip().upper())[:36]
        if not txt:
            continue
        clean_cards.append(
            {
                "text": txt,
                "from": from_id,
                "to": to_id,
                "y": 0.14,
                "size": 76 if len(txt) <= 26 else 68,
                "color": normalize_hex(c.color, "#facc15"),
            }
        )

    set_name = bundle.set_name if bundle.set_name in VALID_SETS else ("home" if episode_index % 2 else "office")
    look_name = bundle.look if bundle.look in VALID_LOOKS else ("bright" if set_name == "home" else "cinematic")

    cast_list: list[dict] = []
    cast_ids: list[str] = []
    for ci, member in enumerate(bundle.cast[:3]):
        cid = re.sub(r"[^a-z0-9_]", "", (member.id or f"actor{ci}").lower()) or f"actor{ci}"
        if cid in cast_ids:
            cid = f"{cid}_{ci}"
        cast_ids.append(cid)
        cx, cz, cry = DEFAULT_CAST_COORDS[ci % len(DEFAULT_CAST_COORDS)]
        if set_name == "home" and ci < 2:
            cz = -20.8

        cdict: dict = {
            "id": cid,
            "jacket": normalize_hex(member.jacket, "#0f172a"),
            "jacket2": normalize_hex(member.jacket2, "#1e293b"),
            "details": [d for d in member.details if d in VALID_DETAILS] or ["polo"],
            "x": cx,
            "z": cz,
            "ry": cry,
        }
        if member.pattern_kind in VALID_PATTERNS:
            cdict["pattern"] = [member.pattern_kind, normalize_hex(member.pattern_color, "#1e293b")]
        if member.hat in VALID_HATS:
            cdict["hat"] = member.hat
            cdict["hatCol"] = normalize_hex(member.hat_col, "#1e293b")
            if member.cap_back:
                cdict["capBack"] = True
        if member.moust:
            cdict["moust"] = True
        if member.glasses:
            cdict["glasses"] = True
        if member.tie_col.strip():
            cdict["tieCol"] = normalize_hex(member.tie_col, "#ef4444")
        if member.hanky_col.strip():
            cdict["hankyCol"] = normalize_hex(member.hanky_col, "#facc15")
        if member.collar_col.strip():
            cdict["collarCol"] = normalize_hex(member.collar_col, "#ffffff")
        if member.logo_col.strip():
            cdict["logoCol"] = normalize_hex(member.logo_col, "#facc15")
        cast_list.append(cdict)

    if not cast_ids:
        raise ValueError("Storyboard cast is empty")

    primary_id = cast_ids[0]
    secondary_id = cast_ids[1] if len(cast_ids) > 1 else primary_id

    def sanitize_board(b: BoardSpec) -> dict:
        return {
            "badge": (b.badge or "CONSUMER ALERT")[:28],
            "title": (b.title or script_obj["title"])[:56],
            "stat": (b.stat or "CHECK NOW")[:16],
            "subtitle": (b.subtitle or brief.source_name)[:52],
            "accent": normalize_hex(b.accent, "#ef4444"),
        }

    shots_by_line = {s.line_id: s for s in bundle.shots if s.line_id in valid_line_set}
    clean_shots: list[dict] = []
    for li, line in enumerate(clean_lines):
        lid = line["id"]
        raw_shot = shots_by_line.get(lid) or (bundle.shots[li] if li < len(bundle.shots) else None)
        preset = raw_shot.preset if (raw_shot and raw_shot.preset in VALID_PRESETS) else (
            "establish" if li == 0 else "wide_outro" if li == len(clean_lines) - 1 else "hero_push"
        )
        tgt = raw_shot.target if (raw_shot and raw_shot.target in cast_ids) else primary_id
        cam_obj: dict = {"preset": preset, "target": tgt}
        if preset in ("establish", "two_shot", "whip_pan", "wide_outro"):
            to_cand = raw_shot.to_target.strip() if (raw_shot and raw_shot.to_target) else ""
            cam_obj["toTarget"] = to_cand if to_cand in cast_ids else (
                secondary_id if tgt == primary_id else primary_id
            )

        actor_map: dict[str, dict] = {}
        raw_states = {st.actor_id: st for st in (raw_shot.actor_states if raw_shot else []) if st.actor_id in cast_ids}
        for ci, cid in enumerate(cast_ids):
            st = raw_states.get(cid)
            pose = st.pose if (st and st.pose in VALID_POSES) else ("talk" if cid == tgt else "idle")
            mood = st.mood if (st and st.mood in VALID_MOODS) else ("serious" if cid == tgt else "listen")
            st_dict: dict = {"pose": pose, "mood": mood}
            if st and (st.lip_sync or pose == "talk"):
                st_dict["lipSyncLine"] = lid
            if st and st.bubble in ("!", "?"):
                st_dict["bubble"] = st.bubble
            if st and st.stand_by_board and preset == "ots_board" and ci == 0:
                st_dict["x"] = 0.7
                st_dict["z"] = -23.6
                st_dict["ry"] = 0.38
            actor_map[cid] = st_dict

        shot_out: dict = {"lineId": lid, "cam": cam_obj, "cast": actor_map}
        if raw_shot and raw_shot.update_board:
            shot_out["board"] = sanitize_board(raw_shot.board)
        clean_shots.append(shot_out)

    storyboard_obj = {
        "set": set_name,
        "look": look_name,
        "defaultBoard": sanitize_board(bundle.default_board),
        "cast": cast_list,
        "shots": clean_shots,
    }
    return script_obj, clean_cards, storyboard_obj


def generate_episode_for_brief(
    client,
    types_mod,
    model: str,
    brief: TopicBrief,
    ep_idx: int,
    total_count: int,
    used_slugs: set[str],
    date_prefix: str,
    pace_sec: float,
) -> dict:
    variety_sets = [("office", "cinematic"), ("home", "bright"), ("office", "dusk"), ("home", "cinematic"), ("office", "bright")]
    sug_set, sug_look = variety_sets[ep_idx % len(variety_sets)]
    facts_bullets = "\n".join(f"- {f}" for f in brief.verified_facts)

    prompt = (
        f"Create Episode {ep_idx + 1}/{total_count} in English for a 9:16 3D Animated Short (RicksClips deadpan style).\n"
        f"Category: {brief.category}\n"
        f"Headline: {brief.topic_headline}\n"
        f"Verified Facts (ONLY state verified numbers/dates/codes below; never invent unverified claims):\n{facts_bullets}\n"
        f"Consumer Action: {brief.practical_action}\n"
        f"Source: {brief.source_name} ({brief.source_url})\n\n"
        "SCRIPT RULES:\n"
        "- Title: punchy, curiosity/urgent consumer hook, <= 90 chars, clean title without hashtags like #Shorts.\n"
        "- 8 short spoken lines using ids: hook, ctx, mock, reply, twist, analogy, action, loop.\n"
        "- Target ~145-195 total words (40-60 seconds). Never exceed 250 words.\n"
        "- Line 'mock': a skeptic doubts/mocks why it matters. Line 'analogy': 1 vivid everyday analogy. Line 'loop': ends with '...and nobody...' or '...not even...' for a seamless Shorts loop.\n"
        "- Spoken English with crisp numbers/codes explained clearly.\n\n"
        "CAST & SCENE RULES:\n"
        f"- Prefer set_name='{sug_set}' and look='{sug_look}' for visual variety.\n"
        "- Cast 3 distinct characters with ids: host, skeptic, guest (each with distinct vivid hex shirt colors jacket/jacket2 and varied pattern_kind/details/hat/moust/glasses; use 'none' when unused and '' for unused color fields).\n"
        "- Shots: 8 shots matching line_ids hook..loop in exact order.\n"
        "- Use varied presets: establish on hook, hero_push on ctx, reaction on mock, whip_pan on reply, ots_board (update_board=true, stand_by_board=true on host) on twist, two_shot on analogy, dolly_zoom (panic/pale + bubble '!') on action, wide_outro on loop.\n"
        "- Update board fields concisely on key reveals (keep update_board=false on shots that keep the previous board).\n"
        "- Cards: 3-4 uppercase top callout bars tied to valid line ids (to_line='end' on final action card).\n"
    )

    feedback = ""
    last_err = None
    for attempt in range(1, 3):
        full_prompt = prompt if not feedback else f"{prompt}\n\nPREVIOUS ATTEMPT FAILED VALIDATION — FIX THIS:\n{feedback}"
        resp = call_gemini(
            client,
            model,
            full_prompt,
            make_config(
                types_mod,
                response_mime_type="application/json",
                response_schema=EpisodeBundle,
                thinking_level="LOW",
            ),
            pace_sec=pace_sec,
        )
        bundle = resp.parsed or EpisodeBundle.model_validate_json(resp.text)
        try:
            script_obj, cards_obj, sb_obj = build_episode_json(brief, bundle, ep_idx)
            slug = make_unique_slug(date_prefix, brief.slug_hint, used_slugs)
            ep_dir = EPISODES_DIR / slug
            ep_dir.mkdir(parents=True, exist_ok=True)
            (ep_dir / "script.json").write_text(json.dumps(script_obj, indent=2, ensure_ascii=False), encoding="utf-8")
            (ep_dir / "cards.json").write_text(json.dumps(cards_obj, indent=2, ensure_ascii=False), encoding="utf-8")
            (ep_dir / "storyboard.json").write_text(json.dumps(sb_obj, indent=2, ensure_ascii=False), encoding="utf-8")

            subprocess.run(
                [sys.executable, str(VALIDATE_SCRIPT), "--episode", slug],
                check=True,
            )
            words = sum(len(l["vo"].split()) for l in script_obj["lines"])
            return {
                "slug": slug,
                "title": script_obj["title"],
                "category": brief.category,
                "source": brief.source_name,
                "sourceUrl": brief.source_url,
                "words": words,
                "est_seconds": round(words / 3.4, 1),
            }
        except Exception as exc:
            last_err = exc
            feedback = str(exc)
            print(f"[episode retry {attempt}/2] validation error for {brief.slug_hint}: {feedback}", flush=True)

    raise RuntimeError(f"Failed generating valid episode for '{brief.topic_headline}': {last_err}")


def main() -> None:
    ap = argparse.ArgumentParser(description="Generate daily viral 3D Shorts episodes via Gemini API")
    ap.add_argument("--api-key", default="", help="Gemini API key (or set GEMINI_API_KEY env var)")
    ap.add_argument("--model", default=DEFAULT_MODEL, help="Gemini model ID")
    ap.add_argument("--geo", default="US", help="Google Trends country code (e.g. US, IN, GB)")
    ap.add_argument("--count", type=int, default=5, help="Number of episodes to generate (1-5)")
    ap.add_argument("--topics", nargs="*", default=None, help="Optional explicit topics instead of auto-trends")
    ap.add_argument("--manifest", default="", help="Optional JSON path to write generated slugs + summaries")
    ap.add_argument("--pace", type=float, default=4.2, help="Seconds delay between Gemini calls (free-tier safe)")
    ap.add_argument("--update-notebooks", action="store_true", help="Also run tools/update_batch.py on runner notebooks")
    args = ap.parse_args()

    try:
        from google import genai
        from google.genai import types
    except ImportError as exc:
        raise SystemExit("google-genai is not installed. Run: pip install -U google-genai") from exc

    count = max(1, min(5, args.count))
    api_key = load_api_key(args.api_key)
    client = genai.Client(api_key=api_key)
    today_str = datetime.datetime.now().strftime("%Y-%m-%d")

    custom = [t.strip() for t in (args.topics or []) if t and t.strip()]
    briefs = research_topics(
        client=client,
        types_mod=types,
        model=args.model,
        geo=args.geo,
        count=count,
        today_str=today_str,
        custom_topics=custom,
        pace_sec=args.pace,
    )

    print(f"\nStep 3/3: Generating & validating {len(briefs)} 3D Short episodes...", flush=True)
    used_slugs: set[str] = set()
    generated: list[dict] = []
    for idx, brief in enumerate(briefs):
        print(f"  -> [{idx + 1}/{len(briefs)}] {brief.category}: {brief.topic_headline}", flush=True)
        info = generate_episode_for_brief(
            client=client,
            types_mod=types,
            model=args.model,
            brief=brief,
            ep_idx=idx,
            total_count=len(briefs),
            used_slugs=used_slugs,
            date_prefix=today_str,
            pace_sec=args.pace,
        )
        generated.append(info)
        print(f"     Ready: {info['slug']} | {info['title']} (~{info['est_seconds']}s)", flush=True)

    slugs = [g["slug"] for g in generated]
    if args.manifest:
        mpath = Path(args.manifest)
        mpath.parent.mkdir(parents=True, exist_ok=True)
        mpath.write_text(json.dumps(generated, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\nBatch manifest saved: {mpath}", flush=True)

    if args.update_notebooks:
        subprocess.run([sys.executable, str(TOOLS_DIR / "update_batch.py"), "--slugs", *slugs], check=True)

    print("\nGenerated Episode Slugs:", json.dumps(slugs), flush=True)


if __name__ == "__main__":
    main()
