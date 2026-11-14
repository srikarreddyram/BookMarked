"""Stage `extract`: stream the Open Library dumps and keep only what the
selected works need.

`gzip -dc | grep -F -f patterns` (Aho-Corasick over thousands of fixed
strings) prefilters the multi-GB dumps at disk speed; Python then parses and
verifies only the matching lines. Patterns include the closing quote so that
`/works/OL12W` never matches `/works/OL123W`.
"""

from __future__ import annotations

import collections
import statistics
import subprocess
import time
from pathlib import Path
from typing import Iterator

import orjson

from .normalize import clean_description, clean_isbn, isbn10_to_13, parse_year, text_value
from .select import load_selection

MAX_EDITIONS_PER_WORK = 12


def stream_dump(dump: Path, want: set[str], *, by: str) -> Iterator[tuple[str, str, dict]]:
    """Stream a dump and yield (type, key, record) for lines matching `want`.

    by="key":  match the record's own key column (works, authors dumps)
    by="works": match the first /works/OL..W reference inside the JSON (editions dump)

    `gzip -dc` decompresses in a separate process; Python only does a set
    lookup per line and parses JSON for hits. (BSD grep -F with ~15k patterns
    turned out to be CPU-bound and far slower than this.)
    """
    proc = subprocess.Popen(["gzip", "-dc", str(dump)], stdout=subprocess.PIPE, bufsize=1 << 22)
    assert proc.stdout
    wantb = {w.encode() for w in want}
    for raw in proc.stdout:
        if by == "key":
            t1 = raw.find(b"\t")
            t2 = raw.find(b"\t", t1 + 1)
            key = raw[t1 + 1:t2]
            k = key[key.rfind(b"/") + 1:]
            if k not in wantb:
                continue
        else:
            i = raw.find(b'"/works/OL')
            if i < 0:
                continue
            j = raw.find(b'"', i + 1)
            k = raw[i + 8:j]
            if k not in wantb:
                # An edition may list several works; check the rest only when present.
                rest = raw.find(b'"/works/OL', j)
                found = False
                while rest >= 0:
                    j2 = raw.find(b'"', rest + 1)
                    if raw[rest + 8:j2] in wantb:
                        found = True
                        break
                    rest = raw.find(b'"/works/OL', j2)
                if not found:
                    continue
        parts = raw.rstrip(b"\n").split(b"\t", 4)
        if len(parts) != 5:
            continue
        yield parts[0].decode(), parts[1].decode(), orjson.loads(parts[4])
    proc.wait()


def key_of(ref) -> str | None:
    if isinstance(ref, dict):
        ref = ref.get("key")
    return ref.rsplit("/", 1)[-1] if isinstance(ref, str) else None


def extract_works(dumps: Path, selection: dict[str, dict]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for typ, key, rec in stream_dump(dumps / "ol_dump_works.txt.gz", set(selection), by="key"):
        k = key_of(key)
        if typ != "/type/work" or k not in selection:
            continue
        authors = []
        for a in rec.get("authors", []) or []:
            ak = key_of(a.get("author")) if isinstance(a, dict) else None
            if ak:
                role = (a.get("role") or "author") if isinstance(a, dict) else "author"
                authors.append({"key": ak, "role": role if isinstance(role, str) else "author"})
        out[k] = {
            "key": k,
            "title": rec.get("title"),
            "subtitle": rec.get("subtitle"),
            "description": clean_description(text_value(rec.get("description"))),
            "first_publish_date": rec.get("first_publish_date"),
            "subjects": [s for s in rec.get("subjects", []) if isinstance(s, str)],
            "subject_places": [s for s in rec.get("subject_places", []) if isinstance(s, str)],
            "subject_people": [s for s in rec.get("subject_people", []) if isinstance(s, str)],
            "subject_times": [s for s in rec.get("subject_times", []) if isinstance(s, str)],
            "authors": authors,
            "covers": [c for c in rec.get("covers", []) if isinstance(c, int) and c > 0],
            "links": [{"title": l.get("title"), "url": l.get("url")} for l in rec.get("links", []) if isinstance(l, dict)],
            "last_modified": (rec.get("last_modified") or {}).get("value"),
        }
    return out


def edition_score(e: dict) -> tuple:
    return (bool(e["isbn_13"]), bool(e["cover_id"]), bool(e["page_count"]), e["language"] == "eng", bool(e["publisher"]))


def extract_editions(dumps: Path, selection: dict[str, dict]) -> dict[str, list[dict]]:
    by_work: dict[str, list[dict]] = collections.defaultdict(list)
    for typ, key, rec in stream_dump(dumps / "ol_dump_editions.txt.gz", set(selection), by="works"):
        if typ != "/type/edition":
            continue
        works = [key_of(w) for w in rec.get("works", []) or []]
        wk = next((w for w in works if w in selection), None)
        if not wk:
            continue
        isbn13 = next((i for i in map(clean_isbn, rec.get("isbn_13", []) or []) if i and len(i) == 13), None)
        isbn10 = next((i for i in map(clean_isbn, rec.get("isbn_10", []) or []) if i and len(i) == 10), None)
        if not isbn13 and isbn10:
            isbn13 = isbn10_to_13(isbn10)
        langs = [key_of(l) for l in rec.get("languages", []) or []]
        pages = rec.get("number_of_pages")
        by_work[wk].append({
            "key": key_of(key),
            "title": rec.get("title"),
            "isbn_10": isbn10,
            "isbn_13": isbn13,
            "publisher": next(iter(rec.get("publishers", []) or []), None),
            "publication_date": rec.get("publish_date"),
            "page_count": pages if isinstance(pages, int) and 0 < pages < 20000 else None,
            "language": langs[0] if langs else None,
            "format": rec.get("physical_format"),
            "cover_id": next((c for c in rec.get("covers", []) or [] if isinstance(c, int) and c > 0), None),
        })
    kept: dict[str, list[dict]] = {}
    for wk, eds in by_work.items():
        eds.sort(key=edition_score, reverse=True)
        kept[wk] = eds[:MAX_EDITIONS_PER_WORK]
        # Remember the full edition count/median pages before truncation.
        pages = [e["page_count"] for e in eds if e["page_count"]]
        kept[wk][0]["_all_count"] = len(eds)
        kept[wk][0]["_median_pages"] = int(statistics.median(pages)) if pages else None
    return kept


def extract_authors(dumps: Path, keys: set[str]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for typ, key, rec in stream_dump(dumps / "ol_dump_authors.txt.gz", keys, by="key"):
        k = key_of(key)
        if typ != "/type/author" or k not in keys:
            continue
        remote = rec.get("remote_ids") or {}
        wiki = rec.get("wikipedia")
        links = [l for l in rec.get("links", []) or [] if isinstance(l, dict)]
        if not wiki:
            wiki = next((l.get("url") for l in links if "wikipedia.org" in (l.get("url") or "")), None)
        out[k] = {
            "key": k,
            "name": rec.get("name") or rec.get("personal_name"),
            "alternate_names": [n for n in rec.get("alternate_names", []) or [] if isinstance(n, str)][:12],
            "bio": clean_description(text_value(rec.get("bio"))),
            "birth_date": rec.get("birth_date"),
            "death_date": rec.get("death_date"),
            "wikidata": remote.get("wikidata"),
            "viaf": remote.get("viaf"),
            "isni": remote.get("isni"),
            "wikipedia": wiki if isinstance(wiki, str) else None,
            "photos": [p for p in rec.get("photos", []) or [] if isinstance(p, int) and p > 0],
        }
    return out


def extract_ratings(dumps: Path, selection: dict[str, dict]) -> dict[str, dict]:
    """Aggregate the ratings dump (work, edition, rating, date) per work."""
    import gzip
    acc: dict[str, list[int]] = collections.defaultdict(list)
    latest: dict[str, str] = {}
    with gzip.open(dumps / "ol_dump_ratings.txt.gz", "rt", encoding="utf-8") as fh:
        for line in fh:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 3:
                continue
            wk = key_of(parts[0])
            if wk not in selection:
                continue
            try:
                r = int(parts[2])
            except ValueError:
                continue
            if 1 <= r <= 5:
                acc[wk].append(r)
                if len(parts) > 3 and parts[3] > latest.get(wk, ""):
                    latest[wk] = parts[3]
    return {wk: {"count": len(v), "average": round(sum(v) / len(v), 3), "latest": latest.get(wk)} for wk, v in acc.items()}


def run(data_dir: Path, force: bool = False) -> dict:
    """Each output is skipped when already extracted for the current selection
    (delete data/extracted/ or pass force to redo). Editions run only once
    their dump is present, so extraction can start while it downloads."""
    dumps = data_dir / "dumps"
    selection = load_selection(data_dir)
    out = data_dir / "extracted"
    out.mkdir(exist_ok=True)
    sel_mtime = (data_dir / "selection.jsonl").stat().st_mtime
    stats_path = out / "extract-stats.json"
    stats: dict = orjson.loads(stats_path.read_bytes()) if stats_path.exists() else {}

    def fresh(name: str) -> bool:
        p = out / name
        return not force and p.exists() and p.stat().st_mtime > sel_mtime

    if not fresh("works.json"):
        t = time.time()
        works = extract_works(dumps, selection)
        (out / "works.json").write_bytes(orjson.dumps(works))
        stats["works"] = len(works)
        print(f"extract: works {len(works)}/{len(selection)} in {time.time() - t:.0f}s")
    works = orjson.loads((out / "works.json").read_bytes())

    if not fresh("authors.json"):
        author_keys = {k for d in selection.values() for k in d.get("author_key", [])}
        author_keys |= {a["key"] for w in works.values() for a in w["authors"]}
        t = time.time()
        authors = extract_authors(dumps, author_keys)
        (out / "authors.json").write_bytes(orjson.dumps(authors))
        stats["authors"] = len(authors)
        print(f"extract: authors {len(authors)}/{len(author_keys)} in {time.time() - t:.0f}s")

    if not fresh("ratings.json"):
        t = time.time()
        ratings = extract_ratings(dumps, selection)
        (out / "ratings.json").write_bytes(orjson.dumps(ratings))
        stats["ratings"] = len(ratings)
        print(f"extract: ratings for {len(ratings)} works in {time.time() - t:.0f}s")

    if not fresh("editions.json") and (dumps / "ol_dump_editions.txt.gz").exists():
        t = time.time()
        editions = extract_editions(dumps, selection)
        (out / "editions.json").write_bytes(orjson.dumps(editions))
        stats["works_with_editions"] = len(editions)
        stats["editions"] = sum(len(v) for v in editions.values())
        print(f"extract: {stats['editions']} editions for {len(editions)} works in {time.time() - t:.0f}s")
    elif not (dumps / "ol_dump_editions.txt.gz").exists():
        print("extract: editions dump not downloaded yet — skipped")

    stats_path.write_bytes(orjson.dumps(stats, option=orjson.OPT_INDENT_2))
    return stats
