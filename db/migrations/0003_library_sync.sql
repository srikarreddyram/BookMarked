-- Library sync across a user's own devices (PRD Addendum B, FR-18).
-- Every synced row gets a global uid. Rows that represent the same fact on two
-- devices get a *deterministic* uid derived from the book, so they converge
-- instead of duplicating. Triggers record every change in sync_outbox unless
-- sync_meta.applying = 1 (set while applying remote changes: echo suppression).

CREATE TABLE sync_meta (id INTEGER PRIMARY KEY CHECK (id = 1), applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO sync_meta(id, applying) VALUES (1, 0);

CREATE TABLE sync_outbox (
  tbl        TEXT NOT NULL,
  uid        TEXT NOT NULL,
  changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  PRIMARY KEY (tbl, uid)
) WITHOUT ROWID;

-- Stable cross-device key for a work (same rule as the social sync).
CREATE VIEW work_keys AS
SELECT w.id AS work_id,
       coalesce(w.open_library_key, 'm:' || w.normalized_title || '|' || coalesce(
         (SELECT a.normalized_name FROM work_authors wa JOIN authors a ON a.id = wa.author_id
          WHERE wa.work_id = w.id ORDER BY wa.position LIMIT 1), '')) AS book_key
FROM works w;

-- New columns
ALTER TABLE personal_books ADD COLUMN uid TEXT;
ALTER TABLE reads ADD COLUMN uid TEXT;
ALTER TABLE personal_ratings ADD COLUMN uid TEXT;
ALTER TABLE personal_reviews ADD COLUMN uid TEXT;
ALTER TABLE reading_sessions ADD COLUMN uid TEXT;
ALTER TABLE reading_sessions ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
ALTER TABLE personal_notes ADD COLUMN uid TEXT;
ALTER TABLE shelves ADD COLUMN uid TEXT;
ALTER TABLE shelves ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
ALTER TABLE shelf_books ADD COLUMN uid TEXT;
ALTER TABLE shelf_books ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
ALTER TABLE custom_lists ADD COLUMN uid TEXT;
ALTER TABLE custom_list_items ADD COLUMN uid TEXT;
ALTER TABLE custom_list_items ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
ALTER TABLE reading_goals ADD COLUMN uid TEXT;
ALTER TABLE reading_goals ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

UPDATE reading_sessions SET updated_at = created_at;
UPDATE shelves SET updated_at = created_at;
UPDATE shelf_books SET updated_at = added_at;
UPDATE custom_list_items SET updated_at = added_at;
UPDATE reading_goals SET updated_at = datetime('now');

-- uids for existing rows (shelves/lists first: memberships derive from them)
UPDATE personal_books SET uid = 'pb:' || (SELECT book_key FROM work_keys k WHERE k.work_id = personal_books.work_id);
UPDATE personal_ratings SET uid = 'rt:' || (SELECT k.book_key FROM personal_books pb JOIN work_keys k ON k.work_id = pb.work_id WHERE pb.id = personal_ratings.personal_book_id);
UPDATE reads SET uid = lower(hex(randomblob(16)));
UPDATE personal_reviews SET uid = lower(hex(randomblob(16)));
UPDATE reading_sessions SET uid = lower(hex(randomblob(16)));
UPDATE personal_notes SET uid = lower(hex(randomblob(16)));
UPDATE shelves SET uid = lower(hex(randomblob(16)));
UPDATE custom_lists SET uid = lower(hex(randomblob(16)));
UPDATE shelf_books SET uid = (SELECT s.uid FROM shelves s WHERE s.id = shelf_books.shelf_id) || '/' ||
  (SELECT k.book_key FROM personal_books pb JOIN work_keys k ON k.work_id = pb.work_id WHERE pb.id = shelf_books.personal_book_id);
UPDATE custom_list_items SET uid = (SELECT l.uid FROM custom_lists l WHERE l.id = custom_list_items.list_id) || '/' ||
  (SELECT book_key FROM work_keys k WHERE k.work_id = custom_list_items.work_id);
UPDATE reading_goals SET uid = 'goal:' || year;

CREATE UNIQUE INDEX ux_personal_books_uid ON personal_books(uid);
CREATE UNIQUE INDEX ux_reads_uid ON reads(uid);
CREATE UNIQUE INDEX ux_personal_ratings_uid ON personal_ratings(uid);
CREATE UNIQUE INDEX ux_personal_reviews_uid ON personal_reviews(uid);
CREATE UNIQUE INDEX ux_reading_sessions_uid ON reading_sessions(uid);
CREATE UNIQUE INDEX ux_personal_notes_uid ON personal_notes(uid);
CREATE UNIQUE INDEX ux_shelves_uid ON shelves(uid);
CREATE UNIQUE INDEX ux_shelf_books_uid ON shelf_books(uid);
CREATE UNIQUE INDEX ux_custom_lists_uid ON custom_lists(uid);
CREATE UNIQUE INDEX ux_custom_list_items_uid ON custom_list_items(uid);
CREATE UNIQUE INDEX ux_reading_goals_uid ON reading_goals(uid);

-- ───────── triggers: assign uid on insert ─────────
CREATE TRIGGER uid_personal_books AFTER INSERT ON personal_books WHEN NEW.uid IS NULL BEGIN
  UPDATE personal_books SET uid = 'pb:' || (SELECT book_key FROM work_keys WHERE work_id = NEW.work_id) WHERE id = NEW.id;
END;
CREATE TRIGGER uid_personal_ratings AFTER INSERT ON personal_ratings WHEN NEW.uid IS NULL BEGIN
  UPDATE personal_ratings SET uid = 'rt:' || (SELECT k.book_key FROM personal_books pb JOIN work_keys k ON k.work_id = pb.work_id WHERE pb.id = NEW.personal_book_id) WHERE id = NEW.id;
END;
CREATE TRIGGER uid_reads AFTER INSERT ON reads WHEN NEW.uid IS NULL BEGIN UPDATE reads SET uid = lower(hex(randomblob(16))) WHERE id = NEW.id; END;
CREATE TRIGGER uid_personal_reviews AFTER INSERT ON personal_reviews WHEN NEW.uid IS NULL BEGIN UPDATE personal_reviews SET uid = lower(hex(randomblob(16))) WHERE id = NEW.id; END;
CREATE TRIGGER uid_reading_sessions AFTER INSERT ON reading_sessions WHEN NEW.uid IS NULL BEGIN
  UPDATE reading_sessions SET uid = lower(hex(randomblob(16))), updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = NEW.id;
END;
CREATE TRIGGER uid_personal_notes AFTER INSERT ON personal_notes WHEN NEW.uid IS NULL BEGIN UPDATE personal_notes SET uid = lower(hex(randomblob(16))) WHERE id = NEW.id; END;
CREATE TRIGGER uid_shelves AFTER INSERT ON shelves WHEN NEW.uid IS NULL BEGIN
  UPDATE shelves SET uid = lower(hex(randomblob(16))), updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = NEW.id;
END;
CREATE TRIGGER uid_shelf_books AFTER INSERT ON shelf_books WHEN NEW.uid IS NULL BEGIN
  UPDATE shelf_books SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now'),
    uid = (SELECT uid FROM shelves WHERE id = NEW.shelf_id) || '/' ||
          (SELECT k.book_key FROM personal_books pb JOIN work_keys k ON k.work_id = pb.work_id WHERE pb.id = NEW.personal_book_id)
  WHERE rowid = NEW.rowid;
END;
CREATE TRIGGER uid_custom_lists AFTER INSERT ON custom_lists WHEN NEW.uid IS NULL BEGIN UPDATE custom_lists SET uid = lower(hex(randomblob(16))) WHERE id = NEW.id; END;
CREATE TRIGGER uid_custom_list_items AFTER INSERT ON custom_list_items WHEN NEW.uid IS NULL BEGIN
  UPDATE custom_list_items SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now'),
    uid = (SELECT uid FROM custom_lists WHERE id = NEW.list_id) || '/' || (SELECT book_key FROM work_keys WHERE work_id = NEW.work_id)
  WHERE id = NEW.id;
END;
CREATE TRIGGER uid_reading_goals AFTER INSERT ON reading_goals WHEN NEW.uid IS NULL BEGIN
  UPDATE reading_goals SET uid = 'goal:' || NEW.year, updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE year = NEW.year;
END;

-- ───────── triggers: change tracking (skipped while applying remote changes) ─────────
-- An insert fires the uid trigger, whose UPDATE fires the update trigger below: inserts are tracked too.
CREATE TRIGGER sync_upd_personal_books AFTER UPDATE ON personal_books
WHEN (SELECT applying FROM sync_meta) = 0 AND NEW.uid IS NOT NULL BEGIN
  UPDATE personal_books SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid;
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('personal_books', NEW.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_del_personal_books AFTER DELETE ON personal_books
WHEN (SELECT applying FROM sync_meta) = 0 AND OLD.uid IS NOT NULL BEGIN
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('personal_books', OLD.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_upd_reads AFTER UPDATE ON reads
WHEN (SELECT applying FROM sync_meta) = 0 AND NEW.uid IS NOT NULL BEGIN
  UPDATE reads SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid;
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('reads', NEW.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_del_reads AFTER DELETE ON reads
WHEN (SELECT applying FROM sync_meta) = 0 AND OLD.uid IS NOT NULL BEGIN
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('reads', OLD.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_upd_personal_ratings AFTER UPDATE ON personal_ratings
WHEN (SELECT applying FROM sync_meta) = 0 AND NEW.uid IS NOT NULL BEGIN
  UPDATE personal_ratings SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid;
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('personal_ratings', NEW.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_del_personal_ratings AFTER DELETE ON personal_ratings
WHEN (SELECT applying FROM sync_meta) = 0 AND OLD.uid IS NOT NULL BEGIN
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('personal_ratings', OLD.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_upd_personal_reviews AFTER UPDATE ON personal_reviews
WHEN (SELECT applying FROM sync_meta) = 0 AND NEW.uid IS NOT NULL BEGIN
  UPDATE personal_reviews SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid;
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('personal_reviews', NEW.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_del_personal_reviews AFTER DELETE ON personal_reviews
WHEN (SELECT applying FROM sync_meta) = 0 AND OLD.uid IS NOT NULL BEGIN
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('personal_reviews', OLD.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_upd_reading_sessions AFTER UPDATE ON reading_sessions
WHEN (SELECT applying FROM sync_meta) = 0 AND NEW.uid IS NOT NULL BEGIN
  UPDATE reading_sessions SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid;
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('reading_sessions', NEW.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_del_reading_sessions AFTER DELETE ON reading_sessions
WHEN (SELECT applying FROM sync_meta) = 0 AND OLD.uid IS NOT NULL BEGIN
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('reading_sessions', OLD.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_upd_personal_notes AFTER UPDATE ON personal_notes
WHEN (SELECT applying FROM sync_meta) = 0 AND NEW.uid IS NOT NULL BEGIN
  UPDATE personal_notes SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid;
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('personal_notes', NEW.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_del_personal_notes AFTER DELETE ON personal_notes
WHEN (SELECT applying FROM sync_meta) = 0 AND OLD.uid IS NOT NULL BEGIN
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('personal_notes', OLD.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_upd_shelves AFTER UPDATE ON shelves
WHEN (SELECT applying FROM sync_meta) = 0 AND NEW.uid IS NOT NULL BEGIN
  UPDATE shelves SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid;
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('shelves', NEW.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_del_shelves AFTER DELETE ON shelves
WHEN (SELECT applying FROM sync_meta) = 0 AND OLD.uid IS NOT NULL BEGIN
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('shelves', OLD.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_upd_shelf_books AFTER UPDATE ON shelf_books
WHEN (SELECT applying FROM sync_meta) = 0 AND NEW.uid IS NOT NULL BEGIN
  UPDATE shelf_books SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid;
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('shelf_books', NEW.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_del_shelf_books AFTER DELETE ON shelf_books
WHEN (SELECT applying FROM sync_meta) = 0 AND OLD.uid IS NOT NULL BEGIN
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('shelf_books', OLD.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_upd_custom_lists AFTER UPDATE ON custom_lists
WHEN (SELECT applying FROM sync_meta) = 0 AND NEW.uid IS NOT NULL BEGIN
  UPDATE custom_lists SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid;
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('custom_lists', NEW.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_del_custom_lists AFTER DELETE ON custom_lists
WHEN (SELECT applying FROM sync_meta) = 0 AND OLD.uid IS NOT NULL BEGIN
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('custom_lists', OLD.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_upd_custom_list_items AFTER UPDATE ON custom_list_items
WHEN (SELECT applying FROM sync_meta) = 0 AND NEW.uid IS NOT NULL BEGIN
  UPDATE custom_list_items SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid;
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('custom_list_items', NEW.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_del_custom_list_items AFTER DELETE ON custom_list_items
WHEN (SELECT applying FROM sync_meta) = 0 AND OLD.uid IS NOT NULL BEGIN
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('custom_list_items', OLD.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_upd_reading_goals AFTER UPDATE ON reading_goals
WHEN (SELECT applying FROM sync_meta) = 0 AND NEW.uid IS NOT NULL BEGIN
  UPDATE reading_goals SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid;
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('reading_goals', NEW.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
CREATE TRIGGER sync_del_reading_goals AFTER DELETE ON reading_goals
WHEN (SELECT applying FROM sync_meta) = 0 AND OLD.uid IS NOT NULL BEGIN
  INSERT OR REPLACE INTO sync_outbox(tbl, uid, changed_at) VALUES ('reading_goals', OLD.uid, strftime('%Y-%m-%d %H:%M:%f', 'now'));
END;
