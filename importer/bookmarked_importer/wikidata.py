"""Stage `wikidata`: author facts, portraits (with Commons licensing),
series membership/order and literary awards.

Matching is only ever by explicit identifier (Open Library ID P648, or the
Wikidata QID recorded on the Open Library author) — never by name.
"""

from __future__ import annotations

import re
from pathlib import Path

import orjson

from .http import CachedClient
from .select import load_selection

SPARQL = "https://query.wikidata.org/sparql"
COMMONS = "https://commons.wikimedia.org/w/api.php"
BATCH = 150


def sparql(http: CachedClient, query: str) -> list[dict]:
    data = http.get_json(SPARQL, method="POST", data={"query": query, "format": "json"},
                         headers={"Accept": "application/sparql-results+json"})
    rows = []
    for b in (data or {}).get("results", {}).get("bindings", []):
        rows.append({k: v["value"] for k, v in b.items()})
    return rows


def sparql_batched(http: CachedClient, template: str, items: list[str], fmt) -> list[dict]:
    """Run a VALUES query; on HTTP 400 bisect the batch so one malformed id
    is skipped (and reported) instead of failing the whole stage."""
    import httpx
    try:
        return sparql(http, template.format(values=" ".join(fmt(i) for i in items)))
    except httpx.HTTPStatusError as e:
        if e.response.status_code != 400:
            raise
        if len(items) == 1:
            print(f"wikidata: skipping id rejected by the endpoint: {items[0]!r}")
            return []
        mid = len(items) // 2
        return sparql_batched(http, template, items[:mid], fmt) + sparql_batched(http, template, items[mid:], fmt)


def qid(uri: str | None) -> str | None:
    return uri.rsplit("/", 1)[-1] if uri else None


def chunks(seq: list, n: int):
    for i in range(0, len(seq), n):
        yield seq[i:i + n]


AUTHOR_Q = """
SELECT ?olid ?item ?desc ?birth ?death ?countryLabel ?occLabel ?image ?article WHERE {{
  VALUES ?olid {{ {values} }}
  ?item wdt:P648 ?olid .
  OPTIONAL {{ ?item schema:description ?desc FILTER(LANG(?desc) = "en") }}
  OPTIONAL {{ ?item wdt:P569 ?birth }}
  OPTIONAL {{ ?item wdt:P570 ?death }}
  OPTIONAL {{ ?item wdt:P27 ?country }}
  OPTIONAL {{ ?item wdt:P106 ?occ }}
  OPTIONAL {{ ?item wdt:P18 ?image }}
  OPTIONAL {{ ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }}
  SERVICE wikibase:label {{ bd:serviceParam wikibase:language "en". }}
}}
"""

AUTHOR_BY_QID_Q = AUTHOR_Q.replace("VALUES ?olid {{ {values} }}\n  ?item wdt:P648 ?olid .",
                                   "VALUES ?item {{ {values} }}\n  OPTIONAL {{ ?item wdt:P648 ?olid }}")

SERIES_Q = """
SELECT ?olid ?series ?seriesLabel ?seriesDesc ?ord ?pub WHERE {{
  VALUES ?olid {{ {values} }}
  ?work wdt:P648 ?olid ; p:P179 ?st .
  ?st ps:P179 ?series .
  OPTIONAL {{ ?st pq:P1545 ?ord }}
  OPTIONAL {{ ?work wdt:P577 ?pub }}
  OPTIONAL {{ ?series schema:description ?seriesDesc FILTER(LANG(?seriesDesc) = "en") }}
  SERVICE wikibase:label {{ bd:serviceParam wikibase:language "en". }}
}}
"""

AWARDS_Q = """
SELECT ?olid ?award ?awardLabel ?date WHERE {{
  VALUES ?olid {{ {values} }}
  ?work wdt:P648 ?olid ; p:P166 ?ast .
  ?ast ps:P166 ?award .
  OPTIONAL {{ ?ast pq:P585 ?date }}
  SERVICE wikibase:label {{ bd:serviceParam wikibase:language "en". }}
}}
"""

WORK_QID_Q = """
SELECT ?olid ?work WHERE {{
  VALUES ?olid {{ {values} }}
  ?work wdt:P648 ?olid .
}}
"""


def fetch_authors(http: CachedClient, ol_keys: list[str], qids_without_ol: list[str]) -> dict[str, dict]:
    merged: dict[str, dict] = {}

    def absorb(rows: list[dict], key_field: str) -> None:
        for r in rows:
            k = r.get(key_field)
            if key_field == "item":
                k = qid(k)
            if not k:
                continue
            a = merged.setdefault(k, {"qid": qid(r.get("item")), "olid": r.get("olid"), "countries": [], "occupations": []})
            for src, dst in (("desc", "description"), ("birth", "birth"), ("death", "death"), ("image", "image"), ("article", "wikipedia")):
                if r.get(src) and not a.get(dst):
                    a[dst] = r[src]
            c = r.get("countryLabel")
            if c and not re.fullmatch(r"Q\d+", c) and c not in a["countries"]:
                a["countries"].append(c)
            o = r.get("occLabel")
            if o and not re.fullmatch(r"Q\d+", o) and o not in a["occupations"]:
                a["occupations"].append(o)

    for i, batch in enumerate(chunks(ol_keys, BATCH)):
        absorb(sparql_batched(http, AUTHOR_Q, batch, lambda k: f'"{k}"'), "olid")
        if i % 10 == 0:
            print(f"wikidata: authors by OL id {min((i + 1) * BATCH, len(ol_keys))}/{len(ol_keys)}")
    by_qid: dict[str, dict] = {}
    for batch in chunks(qids_without_ol, BATCH):
        absorb(sparql_batched(http, AUTHOR_BY_QID_Q, batch, lambda q: f"wd:{q}"), "item")
    for k, v in list(merged.items()):
        if k.startswith("Q"):
            by_qid[k] = merged.pop(k)
    return {"by_olid": merged, "by_qid": by_qid}


def fetch_commons(http: CachedClient, image_urls: list[str]) -> dict[str, dict]:
    """Licence/attribution for Commons images (P18 values are Special:FilePath URLs)."""
    titles = {}
    for u in image_urls:
        name = u.rsplit("/", 1)[-1]
        from urllib.parse import unquote
        titles["File:" + unquote(name).replace("_", " ")] = u
    out: dict[str, dict] = {}
    for batch in chunks(sorted(titles), 50):
        data = http.get_json(COMMONS, {
            "action": "query", "format": "json", "prop": "imageinfo", "titles": "|".join(batch),
            "iiprop": "url|extmetadata", "iiurlwidth": "400", "iiextmetadatafilter": "LicenseShortName|Artist|Credit|LicenseUrl",
        })
        normalized = {n["to"]: n["from"] for n in (data or {}).get("query", {}).get("normalized", [])}
        for page in (data or {}).get("query", {}).get("pages", {}).values():
            info = (page.get("imageinfo") or [{}])[0]
            meta = info.get("extmetadata") or {}
            title = normalized.get(page.get("title"), page.get("title"))
            src = titles.get(title)
            if not src or not info.get("thumburl"):
                continue
            artist = re.sub(r"<[^>]+>", "", (meta.get("Artist") or {}).get("value", "")).strip()
            out[src] = {
                "thumb": info["thumburl"],
                "page": info.get("descriptionurl"),
                "license": (meta.get("LicenseShortName") or {}).get("value"),
                "license_url": (meta.get("LicenseUrl") or {}).get("value"),
                "artist": artist[:300] or None,
            }
    return out


def run(data_dir: Path, http: CachedClient) -> dict:
    selection = load_selection(data_dir)
    ext = data_dir / "extracted"
    authors = orjson.loads((ext / "authors.json").read_bytes())
    works = orjson.loads((ext / "works.json").read_bytes())

    # Only enrich authors who appear as primary authors of selected works
    # (co-credited illustrators/editors keep their Open Library data).
    ol_keys = sorted(authors)
    qids_without_ol = sorted({a["wikidata"].strip() for a in authors.values()
                              if isinstance(a.get("wikidata"), str) and re.fullmatch(r"Q\d+", a["wikidata"].strip())})
    res = fetch_authors(http, ol_keys, qids_without_ol)
    print(f"wikidata: {len(res['by_olid'])} authors matched by OL id, {len(res['by_qid'])} by QID")

    images = sorted({a["image"] for d in (res["by_olid"], res["by_qid"]) for a in d.values() if a.get("image")})
    commons = fetch_commons(http, images)
    print(f"commons: licence data for {len(commons)}/{len(images)} portraits")

    work_keys = sorted(selection)
    series_rows, award_rows, work_qids = [], [], {}
    for i, batch in enumerate(chunks(work_keys, BATCH)):
        quote = lambda k: f'"{k}"'  # noqa: E731
        series_rows += sparql_batched(http, SERIES_Q, batch, quote)
        award_rows += sparql_batched(http, AWARDS_Q, batch, quote)
        for r in sparql_batched(http, WORK_QID_Q, batch, quote):
            work_qids[r["olid"]] = qid(r["work"])
        if i % 20 == 0:
            print(f"wikidata: works {min((i + 1) * BATCH, len(work_keys))}/{len(work_keys)}")

    series = []
    for r in series_rows:
        label = r.get("seriesLabel")
        if not label or re.fullmatch(r"Q\d+", label):
            continue
        ord_raw = r.get("ord")
        try:
            order = float(ord_raw) if ord_raw else None
        except ValueError:
            order = None
        series.append({"work": r["olid"], "series_qid": qid(r["series"]), "name": label,
                       "description": r.get("seriesDesc"), "order": order,
                       "pub_year": int(r["pub"][:4]) if r.get("pub", "")[:4].isdigit() else None})
    awards = []
    for r in award_rows:
        label = r.get("awardLabel")
        if not label or re.fullmatch(r"Q\d+", label):
            continue
        awards.append({"work": r["olid"], "award_qid": qid(r["award"]), "name": label,
                       "year": int(r["date"][:4]) if r.get("date", "")[:4].isdigit() else None})

    out = {"authors": res, "commons": commons, "series": series, "awards": awards, "work_qids": work_qids}
    (ext / "wikidata.json").write_bytes(orjson.dumps(out))
    stats = {"authors_by_olid": len(res["by_olid"]), "authors_by_qid": len(res["by_qid"]), "portraits": len(commons),
             "series_links": len(series), "series": len({s["series_qid"] for s in series}),
             "award_links": len(awards), "work_qids": len(work_qids), "works_total": len(works)}
    print(f"wikidata: {stats}")
    return stats
