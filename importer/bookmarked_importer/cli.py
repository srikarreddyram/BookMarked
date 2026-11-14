"""bookmarked-import: build or refresh the Bookmarked catalogue.

Stages can be run individually or all together:

    bookmarked-import all                 # full pipeline into the app database
    bookmarked-import select              # curate the work list (search API)
    bookmarked-import extract             # stream dumps for the selected works
    bookmarked-import wikidata            # author facts, portraits, series, awards
    bookmarked-import google --limit 500  # optional Google Books enrichment
    bookmarked-import load                # upsert into SQLite (+FTS, vocab)
    bookmarked-import report              # quality report (B-C metrics)

Re-running is safe: catalogue rows are upserted by Open Library key and
personal tables are never written.
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path

from .http import CachedClient

PKG_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATA = PKG_ROOT / ".data"
APP_IDENTIFIER = "app.bookmarked.desktop"


def default_db() -> Path:
    return Path(os.path.expanduser("~")) / "Library" / "Application Support" / APP_IDENTIFIER / "database" / "bookmarked.db"


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="bookmarked-import", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("stage", choices=["all", "download", "select", "extract", "wikidata", "google", "load", "report"])
    ap.add_argument("--data", type=Path, default=DEFAULT_DATA, help="working directory for dumps, cache and intermediates")
    ap.add_argument("--db", type=Path, default=None, help="target SQLite database (default: the app's data directory)")
    ap.add_argument("--limit", type=int, default=None, help="google: max works to enrich this run")
    ap.add_argument("--target", type=int, default=15500, help="select: total works to select")
    args = ap.parse_args(argv)

    data: Path = args.data
    data.mkdir(parents=True, exist_ok=True)
    db = args.db or default_db()
    http = CachedClient(data / "cache", min_interval={
        "openlibrary.org": 1.0, "query.wikidata.org": 2.0, "commons.wikimedia.org": 1.0,
        "www.googleapis.com": 1.2,
    })

    stages = ["select", "extract", "wikidata", "load", "report"] if args.stage == "all" else [args.stage]
    for stage in stages:
        if stage == "download":
            from . import download
            download.main(["works", "authors", "editions", "ratings", "--out", str(data / "dumps")])
        elif stage == "select":
            from . import select
            select.run(data, http, total_target=args.target)
        elif stage == "extract":
            from . import extract
            extract.run(data)
        elif stage == "wikidata":
            from . import wikidata
            wikidata.run(data, http)
        elif stage == "google":
            from . import google_books
            google_books.run(data, http, db, limit=args.limit)
        elif stage == "load":
            from . import load
            load.run(data, db)
        elif stage == "report":
            from . import report
            report.run(data, db)


if __name__ == "__main__":
    main()
