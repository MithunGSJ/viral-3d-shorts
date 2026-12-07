"""Fetch current viral and trending topics across multiple public sources.

Outputs a compact ranked list of topics (Google Trends daily RSS, Hacker News,
Reddit popular/TIL/tech/worldnews, Wikipedia Current Events) for agent selection.

Usage:
    python tools/fetch_trends.py [--limit 20] [--json]
"""

from __future__ import annotations

import argparse
import datetime
import json
import re
import urllib.request
import xml.etree.ElementTree as ET

UA = {"User-Agent": "Mozilla/5.0 (compatible; ViralShortResearcher/1.0)"}


def fetch_bytes(url: str, timeout: int = 12) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def from_google_trends(geo: str = "US") -> list[dict]:
    items = []
    try:
        xml_bytes = fetch_bytes(f"https://trends.google.com/trending/rss?geo={geo}")
        root = ET.fromstring(xml_bytes)
        ns = {"ht": "https://trends.google.com/trending/rss"}
        for item in root.findall("./channel/item")[:12]:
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
                        "title": title,
                        "detail": f"{traffic} | {headline}".strip(" |"),
                        "url": (item.findtext("link") or "").strip(),
                    }
                )
    except Exception as exc:
        items.append({"source": f"google_trends_{geo}", "error": str(exc)})
    return items


def from_hacker_news(count: int = 10) -> list[dict]:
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
                        "title": story["title"],
                        "detail": f"score={story.get('score', 0)}, comments={story.get('descendants', 0)}",
                        "url": story.get("url")
                        or f"https://news.ycombinator.com/item?id={sid}",
                    }
                )
    except Exception as exc:
        items.append({"source": "hacker_news", "error": str(exc)})
    return items


def from_reddit(subreddit: str, count: int = 8) -> list[dict]:
    items = []
    try:
        data = json.loads(
            fetch_bytes(f"https://www.reddit.com/r/{subreddit}/hot.json?limit={count}")
        )
        for child in data.get("data", {}).get("children", []):
            d = child.get("data", {})
            if d.get("stickied"):
                continue
            items.append(
                {
                    "source": f"reddit/r/{subreddit}",
                    "title": d.get("title", ""),
                    "detail": f"upvotes={d.get('score', 0)}, comments={d.get('num_comments', 0)}",
                    "url": f"https://www.reddit.com{d.get('permalink', '')}",
                }
            )
    except Exception as exc:
        items.append({"source": f"reddit/r/{subreddit}", "error": str(exc)})
    return items


def from_wikipedia_most_read() -> list[dict]:
    items = []
    try:
        # Try yesterday UTC (featured feed populates after UTC midnight)
        d = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=1)
        url = f"https://api.wikimedia.org/feed/v1/wikipedia/en/featured/{d:%Y/%m/%d}"
        data = json.loads(fetch_bytes(url))
        for art in data.get("mostread", {}).get("articles", [])[:10]:
            title = art.get("normalizedtitle") or art.get("title", "")
            if title in ("Main_Page", "Special:Search"):
                continue
            extract = re.sub(r"\s+", " ", art.get("extract", ""))[:180]
            items.append(
                {
                    "source": "wikipedia_mostread",
                    "title": title,
                    "detail": f"views={art.get('views', 0)} | {extract}",
                    "url": art.get("content_urls", {}).get("desktop", {}).get("page", ""),
                }
            )
    except Exception as exc:
        items.append({"source": "wikipedia_mostread", "error": str(exc)})
    return items


def main() -> None:
    ap = argparse.ArgumentParser(description="Fetch live viral/trending topics")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--limit", type=int, default=40)
    args = ap.parse_args()

    results = []
    results.extend(from_google_trends("US"))
    results.extend(from_hacker_news(8))
    for sub in ("popular", "todayilearned", "Damnthatsinteresting"):
        results.extend(from_reddit(sub, 6))
    results.extend(from_wikipedia_most_read())
    results = results[: args.limit]

    if args.json:
        print(json.dumps(results, indent=2, ensure_ascii=False))
        return

    for idx, item in enumerate(results, 1):
        if "error" in item:
            print(f"[{item['source']}] ERROR: {item['error']}")
            continue
        print(f"{idx:2d}. [{item['source']}] {item['title']}")
        if item.get("detail"):
            print(f"    {item['detail']}")
        if item.get("url"):
            print(f"    {item['url']}")


if __name__ == "__main__":
    main()
