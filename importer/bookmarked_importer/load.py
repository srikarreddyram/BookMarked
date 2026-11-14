"""Stage `load`: upsert the extracted catalogue into the app's SQLite DB.

Guarantees (PRD §3.4, §7.4):
  * catalogue rows are upserted by Open Library key, so internal ids are stable
    and personal rows keep pointing at the right work;
  * personal tables are never read-modified-written or deleted here;
  * the whole load is one transaction — a failure leaves the DB untouched.
"""

from __future__ import annotations

import collections
import datetime as dt
import re
import sqlite3
import time
from pathlib import Path

import orjson

from .normalize import fold, normalize_author, normalize_title, parse_year, tokens
from .select import load_selection

MIGRATIONS_DIR = Path(__file__).resolve().parents[2] / "db" / "migrations"
PERSONAL_TABLES = ("personal_books", "reads", "personal_ratings", "personal_reviews", "reading_sessions",
                   "personal_notes", "shelves", "shelf_books", "custom_lists", "custom_list_items",
                   "search_history", "reading_goals", "app_settings")
MAX_SUBJECTS = 40
NOISE_SUBJECTS = re.compile(r"^(accessible book|protected daisy|in library|lending library|overdrive|large type books|"
                            r"open library staff picks|nyt:|new york times bestseller|ebooks?|internet archive wishlist|"
                            r"reading level|fiction, general|general|literature|translations into)", re.I)


# Machine-generated tags (e.g. "open_syllabus_project", "nyt:combined-print=2008-01-01").
MACHINE_TAG = re.compile(r"_|[:=]")


def connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, isolation_level=None)
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 10000")
    migrate(conn)
    return conn


def migrate(conn: sqlite3.Connection) -> int:
    files = sorted(MIGRATIONS_DIR.glob("*.sql"))
    current = conn.execute("PRAGMA user_version").fetchone()[0]
    for i, f in enumerate(files, start=1):
        if i <= current:
            continue
        conn.execute("BEGIN")
        try:
            for stmt in split_sql(f.read_text()):
                conn.execute(stmt)
            conn.execute(f"PRAGMA user_version = {i}")
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise
    return conn.execute("PRAGMA user_version").fetchone()[0]


def split_sql(sql: str) -> list[str]:
    """Split a migration into statements (no triggers/semicolons in strings in our schema)."""
    sql = re.sub(r"--[^\n]*", "", sql)
    return [s.strip() for s in sql.split(";") if s.strip()]


def iso_date(wd: str | None) -> str | None:
    if not wd:
        return None
    m = re.match(r"^\+?(\d{4})-(\d{2})-(\d{2})", wd)
    if not m:
        return None
    y, mo, d = m.groups()
    if mo == "00":
        return y
    if d == "00":
        return f"{y}-{mo}"
    return f"{y}-{mo}-{d}"


def personal_fingerprint(conn: sqlite3.Connection) -> dict[str, int]:
    out = {}
    for t in PERSONAL_TABLES:
        rows = conn.execute(f"SELECT * FROM {t}").fetchall()
        out[t] = hash(tuple(map(tuple, rows)))
    return out


def run(data_dir: Path, db_path: Path) -> dict:
    t0 = time.time()
    selection = load_selection(data_dir)
    ext = data_dir / "extracted"
    works = orjson.loads((ext / "works.json").read_bytes())
    authors = orjson.loads((ext / "authors.json").read_bytes())
    editions = orjson.loads((ext / "editions.json").read_bytes()) if (ext / "editions.json").exists() else {}
    ratings = orjson.loads((ext / "ratings.json").read_bytes()) if (ext / "ratings.json").exists() else {}
    wd = orjson.loads((ext / "wikidata.json").read_bytes()) if (ext / "wikidata.json").exists() else {}
    now = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

    conn = connect(db_path)
    before = personal_fingerprint(conn)
    conn.execute("BEGIN IMMEDIATE")
    try:
        stats = _load(conn, selection, works, authors, editions, ratings, wd, now)
        conn.execute("INSERT INTO import_runs(started_at, finished_at, stage, source, stats) VALUES (?,?,?,?,?)",
                     (now, dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S"), "load",
                      "openlibrary+wikidata", orjson.dumps(stats).decode()))
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    after = personal_fingerprint(conn)
    if before != after:
        raise RuntimeError("personal data changed during import — this must never happen")
    conn.execute("PRAGMA optimize")
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    conn.close()
    stats["seconds"] = round(time.time() - t0, 1)
    print(f"load: {stats}")
    return stats


def _load(conn, selection, works, authors, editions, ratings, wd, now) -> dict:
    wd_authors = (wd.get("authors") or {})
    wd_by_olid = wd_authors.get("by_olid", {})
    wd_by_qid = wd_authors.get("by_qid", {})
    commons = wd.get("commons", {})

    # ── authors ──
    for key, a in authors.items():
        w = wd_by_olid.get(key) or (wd_by_qid.get(a["wikidata"]) if a.get("wikidata") else None) or {}
        img = commons.get(w.get("image")) if w.get("image") else None
        attribution = None
        if img:
            attribution = " · ".join(x for x in (img.get("artist"), img.get("license"), "Wikimedia Commons") if x)
        name = a.get("name") or key
        conn.execute(
            """INSERT INTO authors(open_library_key, name, normalized_name, alternate_names, biography, portrait_url,
                 portrait_attribution, portrait_license, birth_date, death_date, nationality, occupation, wikidata_id,
                 wikipedia_url, photo_cover_id, metadata_source, metadata_updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(open_library_key) DO UPDATE SET
                 name=excluded.name, normalized_name=excluded.normalized_name, alternate_names=excluded.alternate_names,
                 biography=excluded.biography, portrait_url=excluded.portrait_url,
                 portrait_attribution=excluded.portrait_attribution, portrait_license=excluded.portrait_license,
                 birth_date=excluded.birth_date, death_date=excluded.death_date, nationality=excluded.nationality,
                 occupation=excluded.occupation, wikidata_id=excluded.wikidata_id, wikipedia_url=excluded.wikipedia_url,
                 photo_cover_id=excluded.photo_cover_id, metadata_source=excluded.metadata_source,
                 metadata_updated_at=excluded.metadata_updated_at""",
            (key, name, normalize_author(name), orjson.dumps(a.get("alternate_names") or []).decode(),
             a.get("bio"), img["thumb"] if img else None, attribution, img.get("license") if img else None,
             iso_date(w.get("birth")) or a.get("birth_date"), iso_date(w.get("death")) or a.get("death_date"),
             ", ".join(w.get("countries", [])[:2]) or None, ", ".join(w.get("occupations", [])[:3]) or None,
             w.get("qid") or a.get("wikidata"), w.get("wikipedia") or a.get("wikipedia"),
             (a.get("photos") or [None])[0], "openlibrary+wikidata" if w else "openlibrary", now),
        )
    author_id = dict(conn.execute("SELECT open_library_key, id FROM authors WHERE open_library_key IS NOT NULL"))

    # ── works ──
    subject_cache: dict[str, int] = dict(conn.execute("SELECT normalized, id FROM subjects"))
    loaded = 0
    for key, s in selection.items():
        w = works.get(key, {})
        eds = editions.get(key, [])
        title = w.get("title") or s["title"]
        langs = s.get("language") or []
        language = "eng" if "eng" in langs else (langs[0] if langs else None)
        median_pages = s.get("number_of_pages_median") or (eds[0].get("_median_pages") if eds else None)
        cover = s.get("cover_i") or (w.get("covers") or [None])[0]
        year = s.get("first_publish_year") or parse_year(w.get("first_publish_date"))
        desc = w.get("description")
        r = ratings.get(key)
        has_rating = bool(s.get("ratings_count")) or bool(r)
        has_isbn = any(e.get("isbn_13") or e.get("isbn_10") for e in eds)
        subj_list = w.get("subjects") or s.get("subject") or []
        completeness = sum(map(bool, (desc, cover, median_pages, year, has_isbn, has_rating, subj_list))) / 7
        conn.execute(
            """INSERT INTO works(open_library_key, title, subtitle, normalized_title, description, first_publish_year,
                 language, languages, primary_cover_id, page_count, edition_count, catalogue_category, popularity,
                 want_to_read_count, completeness, match_confidence, source_url, metadata_source, metadata_updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)
               ON CONFLICT(open_library_key) DO UPDATE SET
                 title=excluded.title, subtitle=excluded.subtitle, normalized_title=excluded.normalized_title,
                 description=excluded.description, first_publish_year=excluded.first_publish_year,
                 language=excluded.language, languages=excluded.languages, primary_cover_id=excluded.primary_cover_id,
                 page_count=excluded.page_count, edition_count=excluded.edition_count,
                 catalogue_category=excluded.catalogue_category, popularity=excluded.popularity,
                 want_to_read_count=excluded.want_to_read_count, completeness=excluded.completeness,
                 source_url=excluded.source_url, metadata_source=excluded.metadata_source,
                 metadata_updated_at=excluded.metadata_updated_at""",
            (key, title, w.get("subtitle") or s.get("subtitle"), normalize_title(title), desc, year, language,
             orjson.dumps(langs[:20]).decode(), cover, median_pages, s.get("edition_count") or len(eds),
             s.get("category"), s.get("readinglog_count") or 0, s.get("want_to_read_count") or 0,
             round(completeness, 3), f"https://openlibrary.org/works/{key}", "openlibrary", now),
        )
        work_id = conn.execute("SELECT id FROM works WHERE open_library_key = ?", (key,)).fetchone()[0]
        loaded += 1

        # authors (dump roles first, then search order)
        conn.execute("DELETE FROM work_authors WHERE work_id = ?", (work_id,))
        seen = set()
        refs = [(a["key"], a.get("role") or "author") for a in w.get("authors", [])] or [(k, "author") for k in s.get("author_key", [])]
        for pos, (ak, role) in enumerate(refs):
            aid = author_id.get(ak)
            if aid and ak not in seen:
                seen.add(ak)
                role = "author" if role.lower() in ("author", "/type/author_role") else role.lower()[:40]
                conn.execute("INSERT OR IGNORE INTO work_authors(work_id, author_id, author_role, position) VALUES (?,?,?,?)",
                             (work_id, aid, role, pos))

        # editions
        for e in eds:
            conn.execute(
                """INSERT INTO editions(work_id, open_library_id, title, isbn_10, isbn_13, publisher, publication_date,
                     page_count, language, format, cover_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(open_library_id) DO UPDATE SET work_id=excluded.work_id, title=excluded.title,
                     isbn_10=excluded.isbn_10, isbn_13=excluded.isbn_13, publisher=excluded.publisher,
                     publication_date=excluded.publication_date, page_count=excluded.page_count,
                     language=excluded.language, format=excluded.format, cover_id=excluded.cover_id""",
                (work_id, e["key"], e.get("title"), e.get("isbn_10"), e.get("isbn_13"), e.get("publisher"),
                 e.get("publication_date"), e.get("page_count"), e.get("language"), e.get("format"), e.get("cover_id")))

        # subjects
        conn.execute("DELETE FROM work_subjects WHERE work_id = ?", (work_id,))
        groups = (("subject", subj_list), ("place", w.get("subject_places", [])),
                  ("person", w.get("subject_people", [])), ("time", w.get("subject_times", [])))
        n = 0
        for kind, items in groups:
            for name in items:
                name = name.strip().rstrip(".")
                norm = fold(name)
                if not norm or len(norm) > 80 or NOISE_SUBJECTS.match(name) or MACHINE_TAG.search(name) or n >= MAX_SUBJECTS:
                    continue
                sid = subject_cache.get(norm)
                if sid is None:
                    sid = conn.execute("INSERT INTO subjects(name, normalized, kind) VALUES (?,?,?)", (name, norm, kind)).lastrowid
                    subject_cache[norm] = sid
                conn.execute("INSERT OR IGNORE INTO work_subjects(work_id, subject_id) VALUES (?,?)", (work_id, sid))
                n += 1

        # external ratings — Open Library (search API's computed average is OL's own figure;
        # fall back to aggregating the ratings dump).
        avg, cnt = s.get("ratings_average"), s.get("ratings_count")
        if not cnt and r:
            avg, cnt = r["average"], r["count"]
        if cnt:
            conn.execute(
                """INSERT INTO external_ratings(work_id, source, average_rating, ratings_count, rating_scale, source_id, source_url, updated_at)
                   VALUES (?, 'openlibrary', ?, ?, 5, ?, ?, ?)
                   ON CONFLICT(work_id, source) DO UPDATE SET average_rating=excluded.average_rating,
                     ratings_count=excluded.ratings_count, source_url=excluded.source_url, updated_at=excluded.updated_at""",
                (work_id, round(avg, 2), cnt, key, f"https://openlibrary.org/works/{key}", now))

        conn.execute("INSERT OR IGNORE INTO external_identifiers(entity_type, entity_id, source, external_id) VALUES ('work', ?, 'openlibrary', ?)", (work_id, key))
        q = (wd.get("work_qids") or {}).get(key)
        if q:
            conn.execute("INSERT OR IGNORE INTO external_identifiers(entity_type, entity_id, source, external_id) VALUES ('work', ?, 'wikidata', ?)", (work_id, q))

    work_id_by_key = dict(conn.execute("SELECT open_library_key, id FROM works WHERE open_library_key IS NOT NULL"))

    # author identifiers
    for key, a in authors.items():
        aid = author_id.get(key)
        for src, val in (("openlibrary", key), ("viaf", a.get("viaf")), ("isni", a.get("isni"))):
            if aid and val:
                conn.execute("INSERT OR IGNORE INTO external_identifiers(entity_type, entity_id, source, external_id) VALUES ('author', ?, ?, ?)", (aid, src, str(val)))

    # ── series ──
    series_members: dict[str, list[dict]] = collections.defaultdict(list)
    for row in wd.get("series", []):
        if row["work"] in work_id_by_key:
            series_members[row["series_qid"]].append(row)
    for sq, rows in series_members.items():
        conn.execute("""INSERT INTO series(name, description, wikidata_id, source) VALUES (?,?,?, 'wikidata')
                        ON CONFLICT(wikidata_id) DO UPDATE SET name=excluded.name, description=excluded.description""",
                     (rows[0]["name"], rows[0].get("description"), sq))
        sid = conn.execute("SELECT id FROM series WHERE wikidata_id = ?", (sq,)).fetchone()[0]
        by_work: dict[str, dict] = {}
        for r in rows:
            prev = by_work.get(r["work"])
            if prev is None or (prev.get("order") is None and r.get("order") is not None):
                by_work[r["work"]] = r
        def pub_year(r):
            wid = work_id_by_key[r["work"]]
            y = conn.execute("SELECT first_publish_year FROM works WHERE id = ?", (wid,)).fetchone()[0]
            return y or r.get("pub_year") or 9999
        ordered = sorted(by_work.values(), key=pub_year)
        for i, r in enumerate(ordered, start=1):
            conn.execute("""INSERT INTO work_series(work_id, series_id, reading_order, publication_order) VALUES (?,?,?,?)
                            ON CONFLICT(work_id, series_id) DO UPDATE SET reading_order=excluded.reading_order,
                              publication_order=excluded.publication_order""",
                         (work_id_by_key[r["work"]], sid, r.get("order"), i))

    # ── awards ──
    for row in wd.get("awards", []):
        wid = work_id_by_key.get(row["work"])
        if not wid:
            continue
        conn.execute("INSERT INTO awards(name, wikidata_id) VALUES (?, ?) ON CONFLICT(wikidata_id) DO UPDATE SET name=excluded.name",
                     (row["name"], row["award_qid"]))
        aid = conn.execute("SELECT id FROM awards WHERE wikidata_id = ?", (row["award_qid"],)).fetchone()[0]
        conn.execute("INSERT OR IGNORE INTO work_awards(work_id, award_id, year) VALUES (?,?,?)", (wid, aid, row.get("year")))

    # ── derived fields ──
    conn.execute("UPDATE authors SET work_count = (SELECT count(*) FROM work_authors wa WHERE wa.author_id = authors.id)")
    conn.execute("UPDATE works SET needs_review = 0, review_reason = NULL WHERE metadata_source = 'openlibrary'")
    dups = conn.execute("""
        SELECT w.normalized_title, wa.author_id, group_concat(w.id) FROM works w
        JOIN work_authors wa ON wa.work_id = w.id AND wa.position = 0
        GROUP BY w.normalized_title, wa.author_id HAVING count(*) > 1""").fetchall()
    for _, _, ids in dups:
        for wid in ids.split(","):
            conn.execute("UPDATE works SET needs_review = 1, review_reason = 'possible duplicate (same title and primary author)' WHERE id = ?", (int(wid),))
    isbn_clash = conn.execute("""SELECT isbn_13 FROM editions WHERE isbn_13 IS NOT NULL
                                 GROUP BY isbn_13 HAVING count(DISTINCT work_id) > 1""").fetchall()
    for (isbn,) in isbn_clash:
        conn.execute("""UPDATE works SET needs_review = 1, review_reason = 'ISBN shared with another work'
                        WHERE id IN (SELECT work_id FROM editions WHERE isbn_13 = ?) AND needs_review = 0""", (isbn,))

    rebuild_search(conn)
    return {"works_loaded": loaded, "authors": len(authors), "duplicate_groups": len(dups), "isbn_clashes": len(isbn_clash)}


def rebuild_search(conn: sqlite3.Connection) -> None:
    """Rebuild FTS tables and the typo-correction vocabulary from catalogue tables."""
    conn.execute("DELETE FROM works_fts")
    conn.execute("""
        INSERT INTO works_fts(rowid, title, subtitle, authors, series, subjects, isbns)
        SELECT w.id, w.title, coalesce(w.subtitle, ''),
          coalesce((SELECT group_concat(a.name, ' ; ') FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id), ''),
          coalesce((SELECT group_concat(s.name, ' ; ') FROM work_series ws JOIN series s ON s.id = ws.series_id WHERE ws.work_id = w.id), ''),
          coalesce((SELECT group_concat(name, ' ; ') FROM (SELECT su.name FROM work_subjects wsu JOIN subjects su ON su.id = wsu.subject_id WHERE wsu.work_id = w.id LIMIT 25)), ''),
          coalesce((SELECT group_concat(coalesce(e.isbn_13, '') || ' ' || coalesce(e.isbn_10, ''), ' ') FROM editions e WHERE e.work_id = w.id), '')
        FROM works w""")
    conn.execute("INSERT INTO works_fts(works_fts) VALUES ('optimize')")
    conn.execute("DELETE FROM authors_fts")
    conn.execute("""INSERT INTO authors_fts(rowid, name, alternate_names)
                    SELECT id, name, coalesce((SELECT group_concat(value, ' ; ') FROM json_each(authors.alternate_names)), '') FROM authors""")

    freq: collections.Counter[str] = collections.Counter()
    for (title, pop) in conn.execute("SELECT title, popularity FROM works"):
        for t in tokens(title):
            freq[t] += 1 + min(int(pop or 0) // 100, 50)
    for (name, wc) in conn.execute("SELECT name, work_count FROM authors"):
        for t in tokens(name):
            freq[t] += 1 + (wc or 0)
    for (name,) in conn.execute("SELECT name FROM series"):
        for t in tokens(name):
            freq[t] += 2
    conn.execute("DELETE FROM search_vocab")
    conn.executemany("INSERT INTO search_vocab(term, freq, len) VALUES (?,?,?)", ((t, f, len(t)) for t, f in freq.items()))
