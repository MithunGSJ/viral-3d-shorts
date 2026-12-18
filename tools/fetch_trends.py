"""Fetch current viral and consumer-relevant trending topics across 5+ categories.

Outputs ranked trending topics across Google Trends RSS, Google News category
feeds (Business/Money, Food & Safety Recalls, Tech & AI, Health & Science,
Entertainment/Scams), Hacker News, and Wikipedia Current Events.

Usage:
    python tools/fetch_trends.py [--limit 40] [--by-category] [--json]
"""

from __future__ import annotations

import argparse
import datetime
import html
import json
import re
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ViralShortResearcher/1.0"}

CONSUMER_CATEGORY_QUERIES: list[tuple[str, str]] = [
    ("Money & Consumer Alerts", "settlement OR refund OR bank fee OR credit card OR IRS OR utility consumer alert"),
    ("Food & Product Recalls", "FDA recall OR USDA recall OR CPSC recall consumer warning"),
    ("Health & Science", "new study health risk OR FDA warning OR nutrition study"),
    ("Tech, AI & Phones", "smartphone OR Android OR iPhone OR AI pricing OR data breach"),
    ("Scams, Travel & Everyday", "scam warning OR airline rule OR viral consumer"),
]


def fetch_bytes(url: str, timeout: int = 12) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def from_google_trends(geo: str = "US", count: int = 10) -> list[dict]:
    items = []
    try:
        xml_bytes = fetch_bytes(f"https://trends.google.com/trending/rss?geo={geo}")
        root = ET.fromstring(xml_bytes)
        ns = {"ht": "https://trends.google.com/trending/rss"}
        for item in root.findall("./channel/item")[:count]:
            title = (item.findtext("title") or "").strip()
            traffic = (item.findtext("ht:approx_traffic", namespaces=ns) or "").strip()
            news = item.find("ht:news_item", namespaces=ns)
            headline = (
                news.findtext("ht:news_item_title", namespaces=ns).strip()
                if news is not None and news.find("ht:news_item_title", namespaces=ns) is not None
                else ""
            )
            if title:
                items.append(
                    {
                        "source": f"google_trends_{geo}",
                        "category": "Viral Search Trends",
                        "title": title,
                        "detail": f"{traffic} | {headline}".strip(" |"),
                        "url": (item.findtext("link") or "").strip(),
                    }
                )
    except Exception as exc:
        items.append({"source": f"google_trends_{geo}", "category": "Viral Search Trends", "error": str(exc)})
    return items


def from_google_news(category: str, query: str, count: int = 6) -> list[dict]:
    items = []
    try:
        q = urllib.parse.quote(f"{query} when:2d")
        url = f"https://news.google.com/rss/search?q={q}&hl=en-US&gl=US&ceid=US:en"
        xml_bytes = fetch_bytes(url)
        root = ET.fromstring(xml_bytes)
        for item in root.findall("./channel/item")[:count]:
            title = (item.findtext("title") or "").strip()
            pub = (item.findtext("pubDate") or "").strip()
            raw_desc = html.unescape(item.findtext("description") or "")
            desc = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", raw_desc)).strip()
            detail = f"{pub} | {desc[:220]}".strip(" |")
            src_el = item.find("source")
            src_url = (src_el.attrib.get("url") if src_el is not None else "") or ""
            if title:
                items.append(
                    {
                        "source": "google_news",
                        "category": category,
                        "title": title,
                        "detail": detail,
                        "url": src_url.strip() or (item.findtext("link") or "").strip(),
                    }
                )
    except Exception as exc:
        items.append({"source": "google_news", "category": category, "error": str(exc)})
    return items


def from_hacker_news(count: int = 8) -> list[dict]:
    items = []
    try:
        ids = json.loads(
            fetch_bytes("https://hacker-news.firebaseio.com/v0/topstories.json")
        )[:count]
        for sid in ids:
            story = json.loads(
                fetch_bytes(f"https://hacker-news.firebaseio.com/v0/item/{sid}.json")
            )
            if story and story.get("title"):
                items.append(
                    {
                        "source": "hacker_news",
                        "category": "Tech, AI & Phones",
                        "title": story["title"],
                        "detail": f"score={story.get('score', 0)}, comments={story.get('descendants', 0)}",
                        "url": story.get("url")
                        or f"https://news.ycombinator.com/item?id={sid}",
                    }
                )
    except Exception as exc:
        items.append({"source": "hacker_news", "category": "Tech, AI & Phones", "error": str(exc)})
    return items


def from_wikipedia_most_read(count: int = 8) -> list[dict]:
    items = []
    try:
        d = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=1)
        url = f"https://api.wikimedia.org/feed/v1/wikipedia/en/featured/{d:%Y/%m/%d}"
        data = json.loads(fetch_bytes(url))
        for art in data.get("mostread", {}).get("articles", [])[:count]:
            title = art.get("normalizedtitle") or art.get("title", "")
            if title in ("Main_Page", "Special:Search"):
                continue
            extract = re.sub(r"\s+", " ", art.get("extract", ""))[:180]
            items.append(
                {
                    "source": "wikipedia_mostread",
                    "category": "Culture & Curious Topics",
                    "title": title,
                    "detail": f"views={art.get('views', 0)} | {extract}",
                    "url": art.get("content_urls", {}).get("desktop", {}).get("page", ""),
                }
            )
    except Exception as exc:
        items.append({"source": "wikipedia_mostread", "category": "Culture & Curious Topics", "error": str(exc)})
    return items


def main() -> None:
    ap = argparse.ArgumentParser(description="Fetch live viral/trending consumer topics")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--by-category", action="store_true", help="Group output by consumer category")
    ap.add_argument("--geo", default="US", help="Google Trends country code (e.g. US, IN, GB)")
    ap.add_argument("--limit", type=int, default=45)
    args = ap.parse_args()

    results = []
    results.extend(from_google_trends(args.geo, 10))
    for cat, query in CONSUMER_CATEGORY_QUERIES:
        results.extend(from_google_news(cat, query, 5))
    results.extend(from_hacker_news(8))
    results.extend(from_wikipedia_most_read(8))
    results = results[: args.limit]

    if args.json:
        print(json.dumps(results, indent=2, ensure_ascii=False))
        return

    if args.by_category:
        grouped: dict[str, list[dict]] = {}
        for item in results:
            grouped.setdefault(item.get("category", "Other"), []).append(item)
        for cat, items in grouped.items():
            print(f"\n=== {cat} ===")
            for idx, item in enumerate(items, 1):
                if "error" in item:
                    print(f"  [ERROR] {item['source']}: {item['error']}")
                    continue
                print(f"  {idx}. [{item['source']}] {item['title']}")
                if item.get("detail"):
                    print(f"     {item['detail']}")
        return

    for idx, item in enumerate(results, 1):
        if "error" in item:
            print(f"[{item['source']}] ERROR: {item['error']}")
            continue
        print(f"{idx:2d}. [{item['category']} | {item['source']}] {item['title']}")
        if item.get("detail"):
            print(f"    {item['detail']}")
        if item.get("url"):
            print(f"    {item['url']}")


if __name__ == "__main__":
    main()
