#!/bin/sh
# Builds src-tauri/resources/catalogue.db.gz: the catalogue only, no personal data,
# shipped inside the app so a fresh install has every book without running the importer.
#   scripts/make-seed.sh [source.db]   (default: the app's database)
set -eu
SRC="${1:-$HOME/Library/Application Support/app.bookmarked.desktop/database/bookmarked.db}"
OUT="$(cd "$(dirname "$0")/.." && pwd)/src-tauri/resources/catalogue.db.gz"
TMP="$(mktemp -d)/catalogue.db"
sqlite3 "$SRC" "VACUUM INTO '$TMP'"
sqlite3 "$TMP" "
  DELETE FROM shelf_books; DELETE FROM shelves; DELETE FROM custom_list_items; DELETE FROM custom_lists;
  DELETE FROM personal_notes; DELETE FROM reading_sessions; DELETE FROM personal_reviews; DELETE FROM personal_ratings;
  DELETE FROM reads; DELETE FROM personal_books; DELETE FROM search_history; DELETE FROM reading_goals; DELETE FROM app_settings;
  DELETE FROM works WHERE metadata_source = 'manual';
  PRAGMA journal_mode = DELETE; VACUUM;"
LEFT=$(sqlite3 "$TMP" "SELECT (SELECT count(*) FROM personal_books)+(SELECT count(*) FROM personal_reviews)+(SELECT count(*) FROM app_settings)+(SELECT count(*) FROM custom_lists)")
[ "$LEFT" = "0" ] || { echo "refusing: personal rows remain" >&2; exit 1; }
gzip -9 -c "$TMP" > "$OUT"
echo "seed: $(sqlite3 "$TMP" 'SELECT count(*) FROM works') works, schema v$(sqlite3 "$TMP" 'PRAGMA user_version') → $OUT ($(du -h "$OUT" | cut -f1))"
rm -f "$TMP"
