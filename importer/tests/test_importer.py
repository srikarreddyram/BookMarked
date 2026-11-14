import sqlite3
from pathlib import Path

import orjson
import pytest

from bookmarked_importer import load
from bookmarked_importer.normalize import (clean_description, clean_isbn, isbn10_to_13, normalize_author,
                                           normalize_title, parse_year)


def test_normalize_title_articles_diacritics_punctuation():
    assert normalize_title("The Lord of the Rings") == "lord of the rings"
    assert normalize_title("Les Misérables") == "miserables"
    assert normalize_title("Harry Potter & the Philosopher's Stone!") == "harry potter and the philosophers stone"
    assert normalize_title("A") == "a"  # never strip to empty


def test_normalize_author_variants_converge():
    a = normalize_author("Tolkien, J. R. R.")
    assert a == normalize_author("J.R.R. Tolkien") == normalize_author("J. R. R. Tolkien") == "j r r tolkien"
    assert normalize_author("King, Jr., Martin Luther").startswith("king")  # 2 commas: left as-is
    assert normalize_author("Gabriel García Márquez") == "gabriel garcia marquez"


def test_isbn_validation_and_conversion():
    assert clean_isbn("0-441-17271-7") == "0441172717"
    assert clean_isbn("978-0-441-17271-9") == "9780441172719"
    assert clean_isbn("9780441172710") is None  # bad checksum
    assert isbn10_to_13("0441172717") == "9780441172719"


def test_parse_year_and_description():
    assert parse_year("June 1965") == 1965
    assert parse_year("c. 1600?") == 1600
    assert parse_year("unknown") is None
    assert clean_description("Great book.\n\n----------\nAlso contained in:\n- X") == "Great book."
    assert clean_description({"value": "x"} if False else "See [here][1].\n\n[1]: http://x") == "See here."


@pytest.fixture
def fixture_data(tmp_path: Path) -> Path:
    d = tmp_path / "data"
    (d / "extracted").mkdir(parents=True)
    selection = [
        {"work_key": "OL1W", "key": "/works/OL1W", "title": "Dune", "author_key": ["OL1A"], "cover_i": 11,
         "first_publish_year": 1965, "language": ["eng", "fre"], "readinglog_count": 900, "ratings_average": 4.25,
         "ratings_count": 120, "edition_count": 2, "category": "speculative", "subject": ["Science fiction"]},
        {"work_key": "OL2W", "key": "/works/OL2W", "title": "Dune Messiah", "author_key": ["OL1A"], "cover_i": 12,
         "first_publish_year": 1969, "language": ["eng"], "readinglog_count": 300, "category": "speculative"},
        {"work_key": "OL3W", "key": "/works/OL3W", "title": "The Guide", "author_key": ["OL2A"], "cover_i": 13,
         "first_publish_year": 1958, "language": ["eng"], "readinglog_count": 50, "category": "indian"},
    ]
    (d / "selection.jsonl").write_bytes(b"".join(orjson.dumps(s) + b"\n" for s in selection))
    works = {"OL1W": {"key": "OL1W", "title": "Dune", "description": "Desert planet.", "subjects": ["Science fiction", "Accessible book", "Arrakis"],
                      "subject_places": ["Arrakis"], "subject_people": [], "subject_times": [], "authors": [{"key": "OL1A", "role": "author"}], "covers": [11]},
             "OL2W": {"key": "OL2W", "title": "Dune Messiah", "subjects": [], "authors": [{"key": "OL1A"}], "covers": [12]},
             "OL3W": {"key": "OL3W", "title": "The Guide", "subjects": ["Indic fiction (English)"], "authors": [{"key": "OL2A"}], "covers": [13]}}
    authors = {"OL1A": {"key": "OL1A", "name": "Frank Herbert", "alternate_names": ["Frank Patrick Herbert"], "bio": "American author.", "wikidata": "Q7934"},
               "OL2A": {"key": "OL2A", "name": "R. K. Narayan", "alternate_names": [], "bio": None}}
    editions = {"OL1W": [{"key": "OL10M", "isbn_13": "9780441172719", "isbn_10": "0441172717", "publisher": "Ace", "page_count": 535,
                          "language": "eng", "cover_id": 11, "_median_pages": 535},
                         {"key": "OL11M", "isbn_13": None, "isbn_10": None, "publisher": "Laffont", "language": "fre"}]}
    wd = {"authors": {"by_olid": {"OL1A": {"qid": "Q7934", "birth": "1920-10-08T00:00:00Z", "countries": ["United States"], "occupations": ["novelist"]}}, "by_qid": {}},
          "commons": {}, "series": [{"work": "OL1W", "series_qid": "Q3", "name": "Dune", "order": 1.0},
                                    {"work": "OL2W", "series_qid": "Q3", "name": "Dune", "order": 2.0}],
          "awards": [{"work": "OL1W", "award_qid": "Q188914", "name": "Hugo Award for Best Novel", "year": 1966}], "work_qids": {"OL1W": "Q190192"}}
    for name, obj in (("works", works), ("authors", authors), ("editions", editions), ("ratings", {}), ("wikidata", wd)):
        (d / "extracted" / f"{name}.json").write_bytes(orjson.dumps(obj))
    return d


def snapshot(conn, table):
    return conn.execute(f"SELECT * FROM {table} ORDER BY 1").fetchall()


def test_load_is_idempotent_and_never_touches_personal_data(fixture_data: Path, tmp_path: Path):
    db = tmp_path / "bookmarked.db"
    load.run(fixture_data, db)
    c = sqlite3.connect(db)
    c.execute("PRAGMA foreign_keys = ON")
    dune_id = c.execute("SELECT id FROM works WHERE open_library_key='OL1W'").fetchone()[0]
    # Simulate the app writing personal data.
    c.execute("INSERT INTO personal_books(work_id, reading_status, current_page) VALUES (?, 'read', 535)", (dune_id,))
    c.execute("INSERT INTO personal_ratings(personal_book_id, rating) VALUES (1, 4.5)")
    c.execute("INSERT INTO personal_reviews(personal_book_id, review_body) VALUES (1, 'Spice must flow')")
    c.execute("INSERT INTO custom_lists(name) VALUES ('Desert books')")
    c.execute("INSERT INTO custom_list_items(list_id, work_id, position) VALUES (1, ?, 0)", (dune_id,))
    c.commit()
    catalogue_before = {t: snapshot(c, t) for t in ("works", "authors", "editions", "work_authors", "subjects", "series", "work_series")}
    personal_before = {t: snapshot(c, t) for t in load.PERSONAL_TABLES}
    c.close()

    load.run(fixture_data, db)  # identical re-run

    c = sqlite3.connect(db)
    for t, rows in personal_before.items():
        assert snapshot(c, t) == rows, f"personal table {t} changed"
    for t, rows in catalogue_before.items():
        after = snapshot(c, t)
        assert len(after) == len(rows), f"{t} row count changed on re-import"
    assert c.execute("SELECT id FROM works WHERE open_library_key='OL1W'").fetchone()[0] == dune_id


def test_load_content(fixture_data: Path, tmp_path: Path):
    db = tmp_path / "b.db"
    load.run(fixture_data, db)
    c = sqlite3.connect(db)
    assert c.execute("SELECT count(*) FROM works").fetchone()[0] == 3
    assert c.execute("SELECT count(*) FROM editions WHERE work_id = (SELECT id FROM works WHERE open_library_key='OL1W')").fetchone()[0] == 2
    # Noise subjects are filtered, places kept with their kind.
    subs = dict(c.execute("SELECT name, kind FROM subjects"))
    assert "Accessible book" not in subs and subs.get("Arrakis") in ("subject", "place")
    # Series order from Wikidata, publication order from years.
    rows = c.execute("SELECT w.title, ws.reading_order, ws.publication_order FROM work_series ws JOIN works w ON w.id = ws.work_id ORDER BY ws.publication_order").fetchall()
    assert rows == [("Dune", 1.0, 1), ("Dune Messiah", 2.0, 2)]
    # Ratings kept per source with scale and count; nothing invented for unrated works.
    assert c.execute("SELECT source, average_rating, ratings_count, rating_scale FROM external_ratings").fetchall() == [("openlibrary", 4.25, 120, 5.0)]
    # Wikidata enrichment by explicit id.
    assert c.execute("SELECT birth_date, nationality FROM authors WHERE open_library_key='OL1A'").fetchone() == ("1920-10-08", "United States")
    # FTS finds by author, ISBN and series; vocab built.
    assert c.execute("SELECT count(*) FROM works_fts WHERE works_fts MATCH 'herbert'").fetchone()[0] == 2
    assert c.execute("SELECT count(*) FROM works_fts WHERE works_fts MATCH '\"9780441172719\"'").fetchone()[0] == 1
    assert c.execute("SELECT count(*) FROM search_vocab WHERE term = 'messiah'").fetchone()[0] == 1
    assert c.execute("SELECT count(*) FROM work_awards").fetchone()[0] == 1
