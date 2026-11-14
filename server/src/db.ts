import { DatabaseSync } from "node:sqlite";

/**
 * Server schema. One SQLite file holds accounts, sessions, friendships and
 * the *shared* subset of each user's library. Private data never arrives here.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id                 INTEGER PRIMARY KEY,
  username           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name       TEXT NOT NULL,
  email              TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash      TEXT NOT NULL,
  profile_visibility TEXT NOT NULL DEFAULT 'friends' CHECK (profile_visibility IN ('private','friends','public')),
  share_activity     INTEGER NOT NULL DEFAULT 1,
  bio                TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  last_sync_at       TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS friend_requests (
  from_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (from_id, to_id)
);
CREATE INDEX IF NOT EXISTS idx_requests_to ON friend_requests(to_id);

-- Stored in both directions for simple lookups.
CREATE TABLE IF NOT EXISTS friends (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  since      TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, friend_id)
);

-- Shared reading state per book. book_key is an Open Library work key, or "m:<title>|<author>" for manual works.
CREATE TABLE IF NOT EXISTS books (
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_key         TEXT NOT NULL,
  title            TEXT NOT NULL,
  author           TEXT,
  cover_id         INTEGER,
  status           TEXT NOT NULL CHECK (status IN ('want_to_read','reading','read','dnf')),
  rating           REAL,
  favourite        INTEGER NOT NULL DEFAULT 0,
  start_date       TEXT,
  finish_date      TEXT,
  updated_at       TEXT NOT NULL,
  PRIMARY KEY (user_id, book_key)
);
CREATE INDEX IF NOT EXISTS idx_books_key ON books(book_key);

CREATE TABLE IF NOT EXISTS reviews (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id    TEXT NOT NULL,
  book_key     TEXT NOT NULL,
  book_title   TEXT NOT NULL,
  book_author  TEXT,
  cover_id     INTEGER,
  title        TEXT,
  body         TEXT NOT NULL,
  spoilers     INTEGER NOT NULL DEFAULT 0,
  rating       REAL,
  review_date  TEXT NOT NULL,
  visibility   TEXT NOT NULL CHECK (visibility IN ('friends','public')),
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (user_id, client_id)
);
CREATE INDEX IF NOT EXISTS idx_reviews_key ON reviews(book_key);

CREATE TABLE IF NOT EXISTS lists (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id    TEXT NOT NULL,
  name         TEXT NOT NULL,
  description  TEXT,
  ranked       INTEGER NOT NULL DEFAULT 1,
  visibility   TEXT NOT NULL CHECK (visibility IN ('friends','public')),
  items        TEXT NOT NULL,           -- JSON [{book_key,title,author,cover_id,note}]
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (user_id, client_id)
);

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('joined','started','finished','rated','reviewed','listed','abandoned')),
  book_key    TEXT,
  title       TEXT,
  author      TEXT,
  cover_id    INTEGER,
  rating      REAL,
  ref_id      TEXT,                     -- review/list client id
  visibility  TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('friends','public')),
  detail      TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f','now'))
);
CREATE INDEX IF NOT EXISTS idx_events_user ON events(user_id, id DESC);

-- Library vault (Addendum B): a user's complete personal library for their own
-- devices. Readable only by its owner. seq orders changes for incremental pulls.
CREATE TABLE IF NOT EXISTS vault (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tbl         TEXT NOT NULL,
  uid         TEXT NOT NULL,
  data        TEXT,                       -- JSON row; NULL when deleted
  updated_at  TEXT NOT NULL,
  deleted     INTEGER NOT NULL DEFAULT 0,
  seq         INTEGER NOT NULL,
  PRIMARY KEY (user_id, tbl, uid)
);
CREATE INDEX IF NOT EXISTS idx_vault_seq ON vault(user_id, seq);
`;

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  return db;
}

export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
