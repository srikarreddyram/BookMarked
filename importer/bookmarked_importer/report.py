"""Stage `report`: measure the catalogue against the PRD's B-C benchmarks and
write import-report.json / import-report.md next to the docs."""

from __future__ import annotations

import datetime as dt
import sqlite3
from pathlib import Path

import orjson

DOCS = Path(__file__).resolve().parents[2] / "docs"
CATEGORY_LABELS = {
    "classics": "Classic literature", "speculative": "Fantasy and science fiction", "mystery": "Mystery and thrillers",
    "contemporary": "Contemporary fiction", "nonfiction": "Non-fiction and history", "indian": "Indian and regional literature",
}


def pct(n: int, d: int) -> float:
    return round(100 * n / d, 1) if d else 0.0


def run(data_dir: Path, db_path: Path) -> dict:
    c = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    q = lambda sql: c.execute(sql).fetchone()[0]  # noqa: E731
    total = q("SELECT count(*) FROM works WHERE metadata_source != 'manual'")
    m = {
        "works": total,
        "authors": q("SELECT count(*) FROM authors"),
        "editions": q("SELECT count(*) FROM editions"),
        "subjects": q("SELECT count(*) FROM subjects"),
        "series": q("SELECT count(*) FROM series"),
        "series_links": q("SELECT count(*) FROM work_series"),
        "awards": q("SELECT count(*) FROM awards"),
        "award_links": q("SELECT count(*) FROM work_awards"),
        "with_author": q("SELECT count(DISTINCT work_id) FROM work_authors"),
        "with_cover": q("SELECT count(*) FROM works WHERE primary_cover_id IS NOT NULL"),
        "with_description": q("SELECT count(*) FROM works WHERE length(description) > 40"),
        "with_isbn": q("SELECT count(DISTINCT work_id) FROM editions WHERE isbn_13 IS NOT NULL OR isbn_10 IS NOT NULL"),
        "with_2_editions": q("SELECT count(*) FROM (SELECT work_id FROM editions GROUP BY work_id HAVING count(*) >= 2)"),
        "with_ol_rating": q("SELECT count(*) FROM external_ratings WHERE source = 'openlibrary'"),
        "with_gb_rating": q("SELECT count(*) FROM external_ratings WHERE source = 'google_books' AND ratings_count > 0"),
        "needs_review": q("SELECT count(*) FROM works WHERE needs_review = 1"),
        "dup_works": q("SELECT count(*) FROM works WHERE review_reason LIKE 'possible duplicate%'"),
        "major_authors": q("SELECT count(*) FROM authors WHERE work_count >= 3"),
        "major_authors_enriched": q("SELECT count(*) FROM authors WHERE work_count >= 3 AND wikidata_id IS NOT NULL AND (nationality IS NOT NULL OR birth_date IS NOT NULL)"),
        "authors_with_portrait": q("SELECT count(*) FROM authors WHERE portrait_url IS NOT NULL OR photo_cover_id IS NOT NULL"),
        "avg_completeness": round(q("SELECT avg(completeness) FROM works") or 0, 3),
    }
    per_cat = dict(c.execute("SELECT catalogue_category, count(*) FROM works WHERE catalogue_category IS NOT NULL GROUP BY 1"))
    checks = [
        ("B-C1", "Unique works ≥ 15,000", total >= 15000, f"{total:,}"),
        ("B-C2", "Works with ≥ 1 author = 100%", m["with_author"] == total, f"{pct(m['with_author'], total)}%"),
        ("B-C3", "Works with cover ≥ 95%", pct(m["with_cover"], total) >= 95, f"{pct(m['with_cover'], total)}%"),
        ("B-C4", "Works with description ≥ 60%", pct(m["with_description"], total) >= 60, f"{pct(m['with_description'], total)}%"),
        ("B-C5", "Works with an ISBN edition ≥ 85%", pct(m["with_isbn"], total) >= 85, f"{pct(m['with_isbn'], total)}%"),
        ("B-C6", "Works with ≥ 2 editions ≥ 50%", pct(m["with_2_editions"], total) >= 50, f"{pct(m['with_2_editions'], total)}%"),
        ("B-C7", "Works with Open Library rating ≥ 60%", pct(m["with_ol_rating"], total) >= 60, f"{pct(m['with_ol_rating'], total)}%"),
        ("B-C8", "Flagged duplicate works < 0.5%", pct(m["dup_works"], total) < 0.5, f"{pct(m['dup_works'], total)}% ({m['dup_works']} flagged)"),
        ("B-C9", "Major authors (≥3 works) enriched ≥ 70%", pct(m["major_authors_enriched"], m["major_authors"]) >= 70,
         f"{pct(m['major_authors_enriched'], m['major_authors'])}% of {m['major_authors']}"),
        ("B-C10", "Each category ≥ 1,500", all(per_cat.get(k, 0) >= 1500 for k in CATEGORY_LABELS),
         ", ".join(f"{k} {per_cat.get(k, 0):,}" for k in CATEGORY_LABELS)),
    ]
    sel_stats_path = data_dir / "selection-stats.json"
    sel = orjson.loads(sel_stats_path.read_bytes()) if sel_stats_path.exists() else {}
    report = {"generated_at": dt.datetime.now().isoformat(timespec="seconds"), "metrics": m, "per_category": per_cat,
              "checks": [{"id": i, "name": n, "pass": p, "value": v} for i, n, p, v in checks], "selection": sel}
    DOCS.mkdir(exist_ok=True)
    (DOCS / "import-report.json").write_bytes(orjson.dumps(report, option=orjson.OPT_INDENT_2))

    lines = [f"# Catalogue import report", "", f"Generated {report['generated_at']} from `{db_path.name}`.", "",
             "## Benchmarks", "", "| ID | Benchmark | Result | Value |", "|---|---|---|---|"]
    lines += [f"| {i} | {n} | {'PASS' if p else 'FAIL'} | {v} |" for i, n, p, v in checks]
    lines += ["", "## Composition", "", "| Category | Works |", "|---|---|"]
    lines += [f"| {CATEGORY_LABELS.get(k, k)} | {per_cat.get(k, 0):,} |" for k in CATEGORY_LABELS]
    lines += ["", "## Counts", "", "| Metric | Value |", "|---|---|"]
    lines += [f"| {k.replace('_', ' ')} | {v:,} |" if isinstance(v, int) else f"| {k.replace('_', ' ')} | {v} |" for k, v in m.items()]
    flagged = c.execute("""SELECT w.title, w.open_library_key, w.review_reason FROM works w WHERE needs_review = 1
                           ORDER BY w.popularity DESC LIMIT 40""").fetchall()
    if flagged:
        lines += ["", "## Flagged for review (top 40 by readership)", "", "| Work | OL key | Reason |", "|---|---|---|"]
        lines += [f"| {t} | {k} | {r} |" for t, k, r in flagged]
    (DOCS / "import-report.md").write_text("\n".join(lines) + "\n")
    for i, n, p, v in checks:
        print(f"{'PASS' if p else 'FAIL'}  {i:6} {n:45} {v}")
    return report
