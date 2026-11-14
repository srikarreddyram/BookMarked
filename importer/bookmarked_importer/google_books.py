"""Stage `google` (optional): enrich works from the Google Books API.

Matches by ISBN only (exact identifier, never title guessing). Stores the
source's own average rating and count under source `google_books`, and fills
catalogue gaps (description, page count, publisher) without overwriting
Open Library values. Quota-aware: uses GOOGLE_BOOKS_API_KEY if set, caches
every response, stops cleanly on quota errors, and is resumable.
"""

from __future__ import annotations

import datetime as dt
import os
import sqlite3
from pathlib import Path

from .http import CachedClient
from .load import connect

API = "https://www.googleapis.com/books/v1/volumes"


def run(data_dir: Path, http: CachedClient, db_path: Path, limit: int | None = None) -> dict:
    conn = connect(db_path)
    key = os.environ.get("GOOGLE_BOOKS_API_KEY")
    now = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    # Most-read works first, skipping ones already enriched.
    rows = conn.execute("""
        SELECT w.id, (SELECT e.isbn_13 FROM editions e WHERE e.work_id = w.id AND e.isbn_13 IS NOT NULL
                      ORDER BY (e.language = 'eng') DESC, e.cover_id IS NOT NULL DESC LIMIT 1)
        FROM works w
        WHERE NOT EXISTS (SELECT 1 FROM external_ratings r WHERE r.work_id = w.id AND r.source = 'google_books')
        ORDER BY w.popularity DESC""").fetchall()
    rows = [(wid, isbn) for wid, isbn in rows if isbn][: limit or None]
    done = matched = 0
    for wid, isbn in rows:
        params = {"q": f"isbn:{isbn}", "maxResults": "1", "projection": "full"}
        if key:
            params["key"] = key
        try:
            data = http.get_json(API, params, retries=3)
        except RuntimeError:
            print("google: quota or network exhausted; stopping (re-run later to resume)")
            break
        done += 1
        item = ((data or {}).get("items") or [None])[0]
        info = (item or {}).get("volumeInfo") or {}
        conn.execute("BEGIN")
        conn.execute(
            """INSERT INTO external_ratings(work_id, source, average_rating, ratings_count, rating_scale, source_id, source_url, updated_at)
               VALUES (?, 'google_books', ?, ?, 5, ?, ?, ?)
               ON CONFLICT(work_id, source) DO UPDATE SET average_rating=excluded.average_rating,
                 ratings_count=excluded.ratings_count, source_id=excluded.source_id, source_url=excluded.source_url,
                 updated_at=excluded.updated_at""",
            (wid, info.get("averageRating"), info.get("ratingsCount") or 0, (item or {}).get("id"),
             info.get("infoLink"), now))
        if item:
            matched += 1
            conn.execute("UPDATE editions SET google_books_id = ? WHERE isbn_13 = ? AND work_id = ?", (item["id"], isbn, wid))
            conn.execute("""UPDATE works SET description = coalesce(description, ?), page_count = coalesce(page_count, ?)
                            WHERE id = ?""", (info.get("description"), info.get("pageCount"), wid))
        conn.execute("COMMIT")
        if done % 100 == 0:
            print(f"google: {done}/{len(rows)} looked up, {matched} matched")
    conn.close()
    stats = {"looked_up": done, "matched": matched}
    print(f"google: {stats}")
    return stats
