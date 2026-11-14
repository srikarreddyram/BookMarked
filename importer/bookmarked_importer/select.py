"""Stage `select`: choose ~15,000 works by evidence of readership.

Open Library's dumps carry no popularity signal, so curation uses the search
API's reading-log counts (how many OL readers shelved the work). Each category
is a set of Solr queries; candidates are filtered for usable metadata,
deduplicated, and allocated to categories (scarcest category first), then the
total is topped up from the best remaining candidates.
"""

from __future__ import annotations

import collections
from dataclasses import dataclass, field
from pathlib import Path

import orjson

from .http import CachedClient
from .normalize import normalize_author, normalize_title

SEARCH_URL = "https://openlibrary.org/search.json"
FIELDS = ",".join([
    "key", "title", "subtitle", "author_name", "author_key", "first_publish_year", "cover_i",
    "edition_count", "language", "subject", "ratings_average", "ratings_count",
    "readinglog_count", "want_to_read_count", "already_read_count", "number_of_pages_median",
])
PAGE = 1000

FICTION_WORDS = {"fiction", "novel", "novels", "stories", "short stories"}
INDIA_WORDS = ("india", "indic", "hindi", "bengali", "tamil", "telugu", "malayalam", "kannada",
               "marathi", "urdu", "gujarati", "punjabi", "sanskrit", "odia", "assamese", "bharat")


@dataclass
class Query:
    q: str
    pages: int = 1
    nonfiction_only: bool = False
    india_check: bool = False      # require Indian author or India-related subject


@dataclass
class Category:
    name: str
    label: str
    queries: list[Query] = field(default_factory=list)


def year(a: str, b: str = "2026") -> str:
    return f"first_publish_year:[{a} TO {b}]"


CATEGORIES: list[Category] = [
    Category("indian", "Indian and regional literature", [
        Query('subject:"Indic fiction (English)"', 2),
        Query('subject:"Indian fiction"', 1),
        Query('subject:"Indic literature"', 1),
        Query('subject:"Hindi fiction"', 1), Query('subject:"Bengali fiction"', 1),
        Query('subject:"Urdu fiction"', 1), Query('subject:"Tamil fiction"', 1),
        Query('subject:"Malayalam fiction"', 1), Query('subject:"Marathi fiction"', 1),
        Query('subject:"Kannada fiction"', 1), Query('subject:"Telugu fiction"', 1),
        Query('place:India', 3, india_check=True),
        Query('subject:"India" AND subject:history', 1, india_check=True),
        *[Query(f"language:{code} AND NOT language:eng", 1, india_check=True)
          for code in ("hin", "ben", "tam", "mal", "mar", "urd", "tel", "kan", "guj", "pan", "san")],
    ]),
    Category("classics", "Classic literature", [
        Query("subject_key:classic_literature", 4),
        Query(f"subject:fiction AND {year('*', '1929')}", 3),
        Query(f"subject:fiction AND {year('1930', '1969')}", 2),
        Query(f"subject:poetry AND {year('*', '1950')}", 1),
        Query(f"subject:drama AND {year('*', '1950')}", 1),
    ]),
    Category("mystery", "Mystery and thrillers", [
        Query("subject:mystery", 3), Query('subject:"detective and mystery stories"', 3),
        Query("subject:thriller", 2), Query("subject:suspense", 2),
        Query('subject:"crime fiction"', 1), Query('subject:"spy stories"', 1),
    ]),
    Category("speculative", "Fantasy and science fiction", [
        Query("subject:fantasy", 3), Query('subject:"science fiction"', 3),
        Query('subject:"fantasy fiction"', 2), Query("subject:dystopias", 1),
        Query("subject:horror", 1), Query('subject:"epic fantasy"', 1),
    ]),
    Category("nonfiction", "Non-fiction and history", [
        Query("subject:history", 3, nonfiction_only=True), Query("subject:biography", 2, nonfiction_only=True),
        Query("subject:science", 1, nonfiction_only=True), Query("subject:philosophy", 1, nonfiction_only=True),
        Query("subject:psychology", 1, nonfiction_only=True), Query('subject:"self-help"', 1, nonfiction_only=True),
        Query("subject:economics", 1, nonfiction_only=True), Query("subject:autobiography", 1, nonfiction_only=True),
        Query("subject:politics", 1, nonfiction_only=True), Query('subject:"popular works"', 1, nonfiction_only=True),
    ]),
    Category("contemporary", "Contemporary fiction", [
        Query(f"subject:fiction AND {year('1980')}", 5),
        Query(f'subject:"historical fiction"', 2),
        Query(f"subject:romance AND {year('1980')}", 1),
        Query('subject:"young adult fiction"', 1),
        Query(f'subject:"humorous fiction"', 1),
    ]),
]

INDIAN_AUTHORS_SPARQL = """
SELECT DISTINCT ?olid WHERE {
  VALUES ?country { wd:Q668 wd:Q129286 wd:Q1775277 }
  ?author wdt:P27 ?country ; wdt:P648 ?olid .
  FILTER(STRENDS(?olid, "A"))
}
"""


def indian_author_keys(http: CachedClient) -> set[str]:
    data = http.get_json(
        "https://query.wikidata.org/sparql",
        {"query": INDIAN_AUTHORS_SPARQL, "format": "json"},
        headers={"Accept": "application/sparql-results+json"},
    )
    return {b["olid"]["value"] for b in data["results"]["bindings"]}


def search(http: CachedClient, q: str, page: int) -> list[dict]:
    data = http.get_json(SEARCH_URL, {"q": q, "sort": "readinglog", "limit": PAGE, "page": page, "fields": FIELDS})
    return (data or {}).get("docs", [])


def usable(doc: dict, require_cover: bool = True) -> bool:
    if not doc.get("key") or not doc.get("title") or not doc.get("author_key"):
        return False
    if require_cover and not doc.get("cover_i"):
        return False
    title = doc["title"].strip().lower()
    if len(title) < 2 or title in {"untitled", "[untitled]", "works", "poems", "selected works"}:
        return False
    return True


def is_fiction(doc: dict) -> bool:
    subs = {s.lower() for s in doc.get("subject", [])[:60]}
    return any(w in s for s in subs for w in FICTION_WORDS)


def india_related(doc: dict, indian_authors: set[str]) -> bool:
    """Indian author (Wikidata nationality), or a work substantially about India
    (≥3 India-related subjects — a single 'India' travel subject is not enough)."""
    if any(k in indian_authors for k in doc.get("author_key", [])):
        return True
    hits = sum(1 for s in doc.get("subject", [])[:80] if any(w in s.lower() for w in INDIA_WORDS))
    return hits >= 3


def run(data_dir: Path, http: CachedClient, target_per_category: int = 2500, total_target: int = 15500) -> dict:
    indian_authors = indian_author_keys(http)
    print(f"select: {len(indian_authors)} Indian authors with Open Library ids (Wikidata)")

    candidates: dict[str, dict[str, dict]] = {c.name: {} for c in CATEGORIES}

    def add(cat: str, doc: dict) -> None:
        doc["title"] = " ".join(doc["title"].split())
        key = doc["key"].rsplit("/", 1)[-1]
        doc["work_key"] = key
        prev = candidates[cat].get(key)
        if prev is None or doc.get("readinglog_count", 0) > prev.get("readinglog_count", 0):
            candidates[cat][key] = doc

    for cat in CATEGORIES:
        for query in cat.queries:
            for page in range(1, query.pages + 1):
                docs = search(http, query.q, page)
                for d in docs:
                    if not usable(d, require_cover=cat.name != "indian"):
                        continue
                    if query.nonfiction_only and is_fiction(d):
                        continue
                    if query.india_check and not india_related(d, indian_authors):
                        continue
                    add(cat.name, d)
                if len(docs) < PAGE:
                    break
        print(f"select: {cat.name}: {len(candidates[cat.name])} candidates")

    # Works by Indian authors (Wikidata nationality), queried in author batches.
    keys = sorted(indian_authors)
    for i in range(0, len(keys), 40):
        q = "author_key:(" + " OR ".join(keys[i:i + 40]) + ")"
        for d in search(http, q, 1):
            if usable(d, require_cover=False):
                add("indian", d)
    print(f"select: indian (incl. author batches): {len(candidates['indian'])} candidates")

    # Allocation: scarcest category first; dedupe by work key and by
    # (normalised title, primary author) which marks OL split-work duplicates.
    chosen: dict[str, dict] = {}
    seen_title_author: dict[tuple[str, str], str] = {}
    skipped_duplicates: list[dict] = []
    order = sorted(CATEGORIES, key=lambda c: len(candidates[c.name]))

    def take(doc: dict, cat: str) -> bool:
        key = doc["work_key"]
        if key in chosen:
            return False
        ta = (normalize_title(doc["title"]), doc["author_key"][0])
        if ta in seen_title_author:
            skipped_duplicates.append({"key": key, "title": doc["title"], "kept": seen_title_author[ta]})
            return False
        doc["category"] = cat
        chosen[key] = doc
        seen_title_author[ta] = key
        return True

    def ranked(cat: str) -> list[dict]:
        docs = list(candidates[cat].values())
        # Prefer works with covers, then readership.
        docs.sort(key=lambda d: (bool(d.get("cover_i")), d.get("readinglog_count", 0), d.get("edition_count", 0)), reverse=True)
        return docs

    per_cat = collections.Counter()
    for cat in order:
        for d in ranked(cat.name):
            if per_cat[cat.name] >= target_per_category:
                break
            if take(d, cat.name):
                per_cat[cat.name] += 1

    # Top-up to reach the overall target from the best remaining candidates.
    if len(chosen) < total_target:
        pool = [(d, c.name) for c in CATEGORIES for d in ranked(c.name) if d["work_key"] not in chosen]
        pool.sort(key=lambda x: (bool(x[0].get("cover_i")), x[0].get("readinglog_count", 0)), reverse=True)
        for d, cat in pool:
            if len(chosen) >= total_target:
                break
            if take(d, cat):
                per_cat[cat] += 1

    out = data_dir / "selection.jsonl"
    with open(out, "wb") as fh:
        for d in chosen.values():
            d["indian_author"] = any(k in indian_authors for k in d.get("author_key", []))
            fh.write(orjson.dumps(d) + b"\n")
    stats = {
        "selected": len(chosen),
        "per_category": dict(per_cat),
        "candidates": {k: len(v) for k, v in candidates.items()},
        "skipped_duplicates": len(skipped_duplicates),
        "indian_authors_wikidata": len(indian_authors),
        "network_calls": http.network_calls,
    }
    (data_dir / "selection-duplicates.json").write_bytes(orjson.dumps(skipped_duplicates, option=orjson.OPT_INDENT_2))
    (data_dir / "selection-stats.json").write_bytes(orjson.dumps(stats, option=orjson.OPT_INDENT_2))
    print(f"select: chose {len(chosen)} works: {dict(per_cat)}")
    return stats


def load_selection(data_dir: Path) -> dict[str, dict]:
    with open(data_dir / "selection.jsonl", "rb") as fh:
        return {d["work_key"]: d for d in map(orjson.loads, fh)}


def normalized_author_names(doc: dict) -> list[str]:
    return [normalize_author(n) for n in doc.get("author_name", [])]
