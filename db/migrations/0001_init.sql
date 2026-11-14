-- Bookmarked schema v1
-- Single source of truth: applied by the Rust core, the Python importer and the TS test harness.
-- Catalogue tables are written by the importer; personal tables only by the app.

-- ───────────────────────────── Catalogue ─────────────────────────────

CREATE TABLE authors (
  id                   INTEGER PRIMARY KEY,
  open_library_key     TEXT UNIQUE,            -- e.g. OL23919A
  name                 TEXT NOT NULL,
  normalized_name      TEXT NOT NULL DEFAULT '',
  alternate_names      TEXT,                   -- JSON array
  biography            TEXT,
  portrait_path        TEXT,                   -- local cached path (optional)
  portrait_url         TEXT,                   -- source URL (Commons)
  portrait_attribution TEXT,
  portrait_license     TEXT,
  birth_date           TEXT,
  death_date           TEXT,
  nationality          TEXT,
  occupation           TEXT,
  wikidata_id          TEXT,
  wikipedia_url        TEXT,
  photo_cover_id       INTEGER,                -- Open Library author photo id (fallback portrait)
  work_count           INTEGER NOT NULL DEFAULT 0,
  metadata_source      TEXT NOT NULL DEFAULT 'openlibrary',
  metadata_updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_authors_normalized ON authors(normalized_name);
CREATE INDEX idx_authors_wikidata ON authors(wikidata_id);

CREATE TABLE works (
  id                   INTEGER PRIMARY KEY,
  open_library_key     TEXT UNIQUE,            -- e.g. OL82563W; NULL for manual works
  title                TEXT NOT NULL,
  subtitle             TEXT,
  normalized_title     TEXT NOT NULL DEFAULT '',
  description          TEXT,
  first_publish_year   INTEGER,
  language             TEXT,                   -- primary ISO 639-2 code
  languages            TEXT,                   -- JSON array of codes across editions
  primary_cover_id     INTEGER,                -- Open Library cover id
  page_count           INTEGER,                -- median across editions
  edition_count        INTEGER NOT NULL DEFAULT 0,
  catalogue_category   TEXT,                   -- classics|speculative|mystery|contemporary|nonfiction|indian
  popularity           INTEGER NOT NULL DEFAULT 0,  -- Open Library reading-log count
  want_to_read_count   INTEGER NOT NULL DEFAULT 0,
  completeness         REAL NOT NULL DEFAULT 0, -- 0..1 metadata completeness score
  match_confidence     REAL NOT NULL DEFAULT 1, -- 0..1
  needs_review         INTEGER NOT NULL DEFAULT 0,
  review_reason        TEXT,
  source_url           TEXT,
  metadata_source      TEXT NOT NULL DEFAULT 'openlibrary',
  metadata_updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_works_normalized_title ON works(normalized_title);
CREATE INDEX idx_works_year ON works(first_publish_year);
CREATE INDEX idx_works_category ON works(catalogue_category, popularity DESC);
CREATE INDEX idx_works_popularity ON works(popularity DESC);
CREATE INDEX idx_works_language ON works(language);

CREATE TABLE work_authors (
  work_id     INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  author_id   INTEGER NOT NULL REFERENCES authors(id) ON DELETE CASCADE,
  author_role TEXT NOT NULL DEFAULT 'author',
  position    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (work_id, author_id, author_role)
);
CREATE INDEX idx_work_authors_author ON work_authors(author_id);

CREATE TABLE editions (
  id                INTEGER PRIMARY KEY,
  work_id           INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  open_library_id   TEXT UNIQUE,              -- e.g. OL7353617M
  google_books_id   TEXT,
  title             TEXT,
  isbn_10           TEXT,
  isbn_13           TEXT,
  publisher         TEXT,
  publication_date  TEXT,
  page_count        INTEGER,
  language          TEXT,
  format            TEXT,
  cover_id          INTEGER
);
CREATE INDEX idx_editions_work ON editions(work_id);
CREATE INDEX idx_editions_isbn13 ON editions(isbn_13);
CREATE INDEX idx_editions_isbn10 ON editions(isbn_10);

CREATE TABLE series (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT,
  wikidata_id TEXT UNIQUE,
  source      TEXT NOT NULL DEFAULT 'wikidata'   -- wikidata|manual
);

CREATE TABLE work_series (
  work_id           INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  series_id         INTEGER NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  reading_order     REAL,
  publication_order INTEGER,
  PRIMARY KEY (work_id, series_id)
);
CREATE INDEX idx_work_series_series ON work_series(series_id);

CREATE TABLE subjects (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  normalized TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL DEFAULT 'subject'      -- subject|genre|place|person|time
);

CREATE TABLE work_subjects (
  work_id    INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  PRIMARY KEY (work_id, subject_id)
);
CREATE INDEX idx_work_subjects_subject ON work_subjects(subject_id);

CREATE TABLE awards (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  wikidata_id TEXT UNIQUE
);

CREATE TABLE work_awards (
  work_id  INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  award_id INTEGER NOT NULL REFERENCES awards(id) ON DELETE CASCADE,
  year     INTEGER,
  PRIMARY KEY (work_id, award_id)
);
CREATE INDEX idx_work_awards_award ON work_awards(award_id);

CREATE TABLE external_ratings (
  id             INTEGER PRIMARY KEY,
  work_id        INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  edition_id     INTEGER REFERENCES editions(id) ON DELETE SET NULL,
  source         TEXT NOT NULL,                  -- openlibrary|google_books
  average_rating REAL,
  ratings_count  INTEGER,
  rating_scale   REAL NOT NULL DEFAULT 5,
  source_id      TEXT,
  source_url     TEXT,
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (work_id, source)
);
CREATE INDEX idx_external_ratings_avg ON external_ratings(source, average_rating);

CREATE TABLE external_identifiers (
  id          INTEGER PRIMARY KEY,
  entity_type TEXT NOT NULL,                     -- work|author|edition
  entity_id   INTEGER NOT NULL,
  source      TEXT NOT NULL,
  external_id TEXT NOT NULL,
  UNIQUE (entity_type, entity_id, source, external_id)
);
CREATE INDEX idx_external_identifiers_lookup ON external_identifiers(source, external_id);

CREATE TABLE import_runs (
  id          INTEGER PRIMARY KEY,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  stage       TEXT NOT NULL,
  source      TEXT,
  stats       TEXT                               -- JSON
);

-- Full-text search over works. Content is denormalised text maintained by
-- rebuild_search() (importer) and by triggers-in-code for manual works.
CREATE VIRTUAL TABLE works_fts USING fts5(
  title, subtitle, authors, series, subjects, isbns,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3 4'
);

CREATE VIRTUAL TABLE authors_fts USING fts5(
  name, alternate_names,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3 4'
);

-- Vocabulary for typo-tolerant correction ("did you mean").
CREATE TABLE search_vocab (
  term TEXT PRIMARY KEY,
  freq INTEGER NOT NULL,
  len  INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX idx_search_vocab_len ON search_vocab(len);

-- ───────────────────────────── Personal ─────────────────────────────

CREATE TABLE personal_books (
  id                  INTEGER PRIMARY KEY,
  work_id             INTEGER NOT NULL UNIQUE REFERENCES works(id) ON DELETE RESTRICT,
  selected_edition_id INTEGER REFERENCES editions(id) ON DELETE SET NULL,
  reading_status      TEXT NOT NULL DEFAULT 'want_to_read'
                      CHECK (reading_status IN ('want_to_read','reading','read','dnf')),
  format              TEXT CHECK (format IS NULL OR format IN ('paperback','hardcover','ebook','audiobook','other')),
  date_added          TEXT NOT NULL DEFAULT (datetime('now')),
  start_date          TEXT,
  finish_date         TEXT,
  current_page        INTEGER NOT NULL DEFAULT 0 CHECK (current_page >= 0),
  total_pages         INTEGER CHECK (total_pages IS NULL OR total_pages > 0),
  is_favourite        INTEGER NOT NULL DEFAULT 0,
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_personal_books_status ON personal_books(reading_status);
CREATE INDEX idx_personal_books_added ON personal_books(date_added);
CREATE INDEX idx_personal_books_finish ON personal_books(finish_date);

-- One row per reading of a book (supports re-reads and fuzzy dates).
CREATE TABLE reads (
  id                     INTEGER PRIMARY KEY,
  personal_book_id       INTEGER NOT NULL REFERENCES personal_books(id) ON DELETE CASCADE,
  status                 TEXT NOT NULL DEFAULT 'reading' CHECK (status IN ('reading','read','dnf')),
  start_date             TEXT,
  start_date_precision   TEXT NOT NULL DEFAULT 'day' CHECK (start_date_precision IN ('day','month','year','unknown')),
  finish_date            TEXT,
  finish_date_precision  TEXT NOT NULL DEFAULT 'day' CHECK (finish_date_precision IN ('day','month','year','unknown')),
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_reads_book ON reads(personal_book_id);
CREATE INDEX idx_reads_finish ON reads(finish_date);

CREATE TABLE personal_ratings (
  id               INTEGER PRIMARY KEY,
  personal_book_id INTEGER NOT NULL UNIQUE REFERENCES personal_books(id) ON DELETE CASCADE,
  rating           REAL NOT NULL CHECK (rating >= 0.5 AND rating <= 5 AND rating * 2 = CAST(rating * 2 AS INTEGER)),
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE personal_reviews (
  id                INTEGER PRIMARY KEY,
  personal_book_id  INTEGER NOT NULL REFERENCES personal_books(id) ON DELETE CASCADE,
  title             TEXT,
  review_body       TEXT NOT NULL DEFAULT '',
  contains_spoilers INTEGER NOT NULL DEFAULT 0,
  review_date       TEXT NOT NULL DEFAULT (date('now')),
  rating_snapshot   REAL,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_personal_reviews_book ON personal_reviews(personal_book_id);
CREATE INDEX idx_personal_reviews_date ON personal_reviews(review_date);

CREATE TABLE reading_sessions (
  id               INTEGER PRIMARY KEY,
  personal_book_id INTEGER NOT NULL REFERENCES personal_books(id) ON DELETE CASCADE,
  session_date     TEXT NOT NULL,
  start_page       INTEGER,
  end_page         INTEGER,
  pages_read       INTEGER CHECK (pages_read IS NULL OR pages_read >= 0),
  duration_minutes INTEGER CHECK (duration_minutes IS NULL OR duration_minutes >= 0),
  notes            TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_reading_sessions_book ON reading_sessions(personal_book_id);
CREATE INDEX idx_reading_sessions_date ON reading_sessions(session_date);

CREATE TABLE personal_notes (
  id               INTEGER PRIMARY KEY,
  personal_book_id INTEGER NOT NULL REFERENCES personal_books(id) ON DELETE CASCADE,
  note             TEXT NOT NULL,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_personal_notes_book ON personal_notes(personal_book_id);

CREATE TABLE shelves (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  color      TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE shelf_books (
  shelf_id         INTEGER NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
  personal_book_id INTEGER NOT NULL REFERENCES personal_books(id) ON DELETE CASCADE,
  added_at         TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (shelf_id, personal_book_id)
);
CREATE INDEX idx_shelf_books_book ON shelf_books(personal_book_id);

CREATE TABLE custom_lists (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  description   TEXT,
  cover_work_id INTEGER REFERENCES works(id) ON DELETE SET NULL,
  is_ranked     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE custom_list_items (
  id       INTEGER PRIMARY KEY,
  list_id  INTEGER NOT NULL REFERENCES custom_lists(id) ON DELETE CASCADE,
  work_id  INTEGER NOT NULL REFERENCES works(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL,
  note     TEXT,
  added_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (list_id, work_id)
);
CREATE INDEX idx_custom_list_items_list ON custom_list_items(list_id, position);

CREATE TABLE search_history (
  id          INTEGER PRIMARY KEY,
  query       TEXT NOT NULL UNIQUE,
  searched_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE reading_goals (
  year         INTEGER PRIMARY KEY,
  target_books INTEGER,
  target_pages INTEGER
);

CREATE TABLE app_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
