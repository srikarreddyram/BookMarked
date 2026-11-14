# Bookmarked

A local-first desktop library for readers: a curated catalogue of 15,500 works you can search offline, plus your own statuses, half-star ratings, reviews, notes, re-reads, sessions, shelves, ranked lists, statistics and a yearly "in review". Nothing leaves your computer.

- Product and engineering plan: [docs/PRD.md](docs/PRD.md)
- Catalogue quality report: [docs/import-report.md](docs/import-report.md)
- Performance measurements: [docs/BENCHMARKS.md](docs/BENCHMARKS.md)

## Layout

```
db/migrations/      SQL schema — the single source of truth for app, importer and tests
src-tauri/          Rust core: SQLite (rusqlite, FTS5), migrations, backup/restore, bmimg:// image cache
src/                React + TypeScript UI
  lib/repo/         All queries (catalogue, search, library, diary, lists, stats, import/export)
  pages/            Screens
server/             Optional accounts & social sync service (Node, Hono, SQLite)
importer/           Python catalogue pipeline (Open Library dumps + search API, Wikidata, Commons, Google Books)
tests/              Vitest suite: repository SQL against real SQLite with the real migrations
scripts/            Benchmarks, demo seeding, dev backend, icon generator
```

## Requirements

- macOS 11+, Xcode Command Line Tools
- Node 22.5+ (uses the built-in `node:sqlite` for tests)
- Rust (stable), via [rustup](https://rustup.rs)
- [uv](https://docs.astral.sh/uv/) for the importer (it fetches Python 3.12 itself)

## Build the catalogue

The importer writes into the app's own database at
`~/Library/Application Support/app.bookmarked.desktop/database/bookmarked.db`. Pass `--db` to target another file.

```sh
cd importer
uv run bookmarked-import download     # ~18 GB of Open Library dumps, parallel and resumable
uv run bookmarked-import all          # select → extract → wikidata → load → report
uv run bookmarked-import google --limit 1000   # optional; set GOOGLE_BOOKS_API_KEY for higher quota
```

Re-running any stage is safe. Catalogue rows are upserted by Open Library key, and personal tables are never written. The `load` stage verifies this by fingerprinting every personal table before and after, and aborts if anything changed.

## Run and build the app

```sh
npm install
npm run tauri dev       # desktop app with hot reload
npm run tauri build     # → src-tauri/target/release/bundle/{macos,dmg}/
```

For UI work in a normal browser, `npm run dev` serves the same SQL and image endpoints from your local database through a dev-only Vite middleware. Set `BOOKMARKED_DATA=/some/dir` to point it at a scratch data directory.

## Tests and benchmarks

```sh
npm test                                   # data layer (Vitest, real SQLite + FTS5)
npm run typecheck
(cd src-tauri && cargo test)               # Rust core: migrations, transactions, backup/restore, image routes
(cd importer && uv run pytest)             # normalisation, ISBNs, idempotent re-import
BOOKMARKED_BENCH_DB=<path to a built db> npm run bench   # writes docs/BENCHMARKS.md
```

## Accounts and friends

Bookmarked can optionally connect to a **Bookmarked server** (in [`server/`](server/README.md)), so friends can follow each other's reading: what you start, finish and rate, plus the reviews and lists you mark *friends* or *public*. Your library stays on your Mac; notes, sessions, shelves and goals are never uploaded.

1. Someone hosts the server (see [server/README.md](server/README.md) for Fly.io or Docker). Everyone who wants to be friends uses the same server URL.
2. In the app: **Settings → Account & friends** → create an account, entering that server URL.
3. **Friends → Find people** → add friends by username. They accept under **Requests**.

The installer bundles the full catalogue, so a friend's fresh install has all 15,500 books immediately. Rebuild the bundle with `scripts/make-seed.sh` after re-importing.

## Data and privacy

- All personal data lives in one SQLite file in the app data folder (Settings → Show data folder).
- An automatic backup is written each day the app is opened, and the last ten are kept. Manual backups and restore are in Settings. Restoring always writes a safety backup of the current state first.
- Exports: full JSON (round-trips into a fresh install) and CSV (library, reviews, reading history, lists). Imports: Bookmarked JSON and CSV reading lists, including Goodreads exports. Rows are matched only by ISBN or exact title and author; anything uncertain is shown for you to confirm.
- Network access is limited to fetching cover and portrait images the first time they're shown (then cached), plus the importer when you run it. There is no telemetry.

## Sources and licences

Bibliographic data from [Open Library](https://openlibrary.org/developers/dumps) (CC0). Author facts, series and awards from [Wikidata](https://www.wikidata.org) (CC0). Portraits from [Wikimedia Commons](https://commons.wikimedia.org), with per-image author and licence shown in the app. Covers are fetched on demand from Open Library for personal use and are not redistributed.
