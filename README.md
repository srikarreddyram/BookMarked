<div align="center">

# Bookmarked

**A personal library for the modern reader.**

Track what you read, rate it in half-stars, write about it, and see your reading life take shape. Your library lives on your Mac, not in someone else's cloud.

![macOS](https://img.shields.io/badge/macOS-11%2B-1d232a?logo=apple&logoColor=white)
![Tauri 2](https://img.shields.io/badge/Tauri-2-16a085?logo=tauri&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-1d232a?logo=react)
![SQLite](https://img.shields.io/badge/SQLite-FTS5-1d232a?logo=sqlite)
![License: MIT](https://img.shields.io/badge/License-MIT-16a085)

![Home: continue reading, by the numbers, reading activity](docs/screenshots/home.jpg)

</div>

---

## Why Bookmarked

Most reading apps are social networks first and libraries second, and your history lives on their servers. Bookmarked inverts that:

- **Local-first.** Everything is one SQLite file on your Mac. Search, statistics and every feature work offline.
- **A real catalogue, out of the box.** It ships with **15,500 curated books** (130,000 editions, 10,800 authors, 626 series) built from Open Library and Wikidata. You never start from an empty database.
- **Honest numbers.** Statistics come only from what you record. Read something "sometime in 2019"? It counts toward 2019 but never gets invented into a month.
- **Friends, if you want them.** An optional, self-hostable server lets friends follow each other's reading. You choose exactly what's shared; private things never leave your Mac.

## Features

<table>
<tr>
<td width="50%"><img src="docs/screenshots/book.jpg" alt="Book page"/><br/><b>Book pages</b>: backdrop from the cover, ratings per source (never blended), your status, half-star rating, reviews, notes, re-reads and sessions.</td>
<td width="50%"><img src="docs/screenshots/library.jpg" alt="Library"/><br/><b>Library</b>: grid, list or table views; filters by status, shelf, author, genre, series, year, language, rating or dates; virtualised for thousands of books.</td>
</tr>
<tr>
<td><img src="docs/screenshots/discover.jpg" alt="Discover"/><br/><b>Search & discover</b>: instant offline search across titles, authors, series, subjects and ISBNs, with typo correction; a daily pick and shelves built from real readership data.</td>
<td><img src="docs/screenshots/author-series.jpg" alt="Author page grouped by series"/><br/><b>Authors</b>: portraits and biographies from Wikidata; works grouped by <i>era</i> (early, middle and late career) or by <i>series</i> in reading order.</td>
</tr>
<tr>
<td><img src="docs/screenshots/stats.jpg" alt="Statistics"/><br/><b>Statistics</b>: books and pages per month and year, a reading-day heatmap, rating and decade distributions, streaks, and time to finish.</td>
<td><img src="docs/screenshots/friends.jpg" alt="Friends feed"/><br/><b>Friends</b>: an activity feed, profiles, and a "friends who read this" panel on every book, with per-review and per-list privacy.</td>
</tr>
</table>

Also included:

- **Diary:** a timeline and calendar of every start, finish and reading session.
- **Lists:** ranked or unranked, reordered by drag and drop, any book in the catalogue.
- **Year in review:** a magazine-style summary of your year, exportable as PNG or PDF.
- **Shelves:** your own tags, with any number of shelves per book.
- **Customisable Home.**
- **Import and export:** full JSON round-trip, plus CSV. Goodreads exports import as-is, and uncertain matches are shown for you to confirm.
- **Backups:** automatic daily, plus manual. Restore always keeps a safety copy first.
- **Keyboard first:** <kbd>⌘K</kbd> to find anything, <kbd>⌘1</kbd>–<kbd>⌘7</kbd> to move between sections, and right-click any cover for actions.

## Install

> Bookmarked currently builds for **Apple Silicon Macs** (macOS 11+).

1. Get `Bookmarked_1.0.0_aarch64.dmg`, either from this repository's **Releases** page once one is published or by building it (see below), and drag the app to Applications.
2. The app isn't signed with an Apple Developer ID yet, so on first launch **right-click the app → Open → Open**. You only need to do this once.
3. That's it. The full catalogue is bundled and unpacks on first launch.

## Friends and accounts (optional)

Bookmarked works fully without an account. To follow friends, everyone signs in to the **same** Bookmarked server:

1. Someone hosts the server: one click on Render with a free MongoDB Atlas database (see [server/README.md](server/README.md)).
2. In the app: **Settings → Account & friends**, enter the server address and create an account.
3. **Friends → Find people**, add each other by username, and accept under **Requests**.

**What's shared:** reading status, dates, ratings and favourites, plus any review or list you mark *Friends* or *Public*.
**Never shared:** private reviews and lists, notes, reading sessions, shelves, goals and search history.

Your profile can be private, friends-only (the default) or public. Deleting your account removes everything from the server; your local library is untouched.

## Build from source

**Requirements:** macOS with Xcode Command Line Tools, [Node](https://nodejs.org) 22.5+, [Rust](https://rustup.rs) (stable), and [uv](https://docs.astral.sh/uv/) for the catalogue importer.

```sh
git clone https://github.com/srikarreddyram/BookMarked.git
cd BookMarked
npm install

# 1. Build the catalogue (≈18 GB of Open Library dumps, downloaded in parallel and resumable)
cd importer
uv run bookmarked-import download
uv run bookmarked-import all        # select → extract → wikidata → load → report
cd ..

# 2. Package the catalogue into the app, then build
scripts/make-seed.sh
npm run tauri build                 # → src-tauri/target/release/bundle/{macos,dmg}
```

For development, run `npm run tauri dev` for the desktop app with hot reload. Alternatively, `npm run dev` serves the UI in a normal browser against your local database through a dev-only backend.

Optional Google Books ratings need a free API key, because Google's shared keyless quota is usually exhausted:

```sh
GOOGLE_BOOKS_API_KEY=… uv run bookmarked-import google --limit 1000
```

## Architecture

```
┌──────────────────────── Bookmarked.app (Tauri 2) ─────────────────────────┐
│ React 19 + TypeScript UI ─ TanStack Query ─ repositories (SQL) ─ invoke() │
│ Rust core: one SQLite connection pair (WAL, FTS5), shared migrations,     │
│            transactional batches, backups, bmimg:// cover/portrait cache  │
└───────────────┬───────────────────────────────────────────┬───────────────┘
                │ same schema                               │ optional HTTPS sync
┌───────────────┴──────────────────┐        ┌───────────────┴───────────────┐
│ importer/ (Python)               │        │ server/ (Node, Hono, MongoDB) │
│ Open Library dumps + search API, │        │ accounts, friends, privacy-   │
│ Wikidata, Commons, Google Books  │        │ checked feed, snapshot sync   │
└──────────────────────────────────┘        └───────────────────────────────┘
```

| Path | What lives there |
|---|---|
| [`src/`](src) | React UI. All queries are in [`src/lib/repo/`](src/lib/repo) |
| [`src-tauri/`](src-tauri) | Rust core: database, migrations, backups, image cache, catalogue seeding |
| [`db/migrations/`](db/migrations) | The schema: one source of truth for the app, importer and tests |
| [`importer/`](importer) | Catalogue pipeline: curation, extraction, enrichment, quality report |
| [`server/`](server) | Optional accounts, friends and library-sync service (Render + MongoDB) |
| [`tests/`](tests) | Data-layer tests on real SQLite with the shipped migrations |
| [`docs/`](docs) | [PRD](docs/PRD.md), [benchmarks](docs/BENCHMARKS.md), [catalogue report](docs/import-report.md) |

## Quality

Every requirement in the [PRD](docs/PRD.md) has a measurable benchmark:

| | Target | Measured |
|---|---|---|
| Local search, 15,500 books (p95) | < 300 ms | **12 ms** |
| Local search, 50,000 books (p95) | < 300 ms | **13 ms** |
| Statistics over 5,000 books and 50,000 sessions | < 1 s | **53 ms** |
| Cold start to interactive | < 3 s | **0.46 s** |
| First sync of a 5,000-book library | < 3 s | **17 ms** |
| Catalogue: works with covers / ISBN editions / descriptions | 95% / 85% / 60% | **100% / 98% / 77%** |

```sh
npm test                          # app data layer (Vitest + real SQLite)
(cd server && npm test)           # auth, privacy matrix, friends, sync
(cd src-tauri && cargo test)      # migrations, transactions, backup, seeding
(cd importer && uv run pytest)    # normalisation, ISBNs, idempotent re-import
BOOKMARKED_BENCH_DB=<db> npm run bench
```

## Data and credits

- **[Open Library](https://openlibrary.org/developers/dumps)** (Internet Archive): bibliographic data (CC0), community ratings, and covers. Covers are fetched on demand and cached locally; none are redistributed.
- **[Wikidata](https://www.wikidata.org)** (CC0): author facts, series order and literary awards.
- **[Wikimedia Commons](https://commons.wikimedia.org)**: author portraits, shown with each image's author and licence.
- **[Google Books](https://developers.google.com/books)**: optional ratings, always labelled by source.

Bookmarked is an independent project, not affiliated with any of these services. Its design is inspired by the editorial feel of film-logging apps, without copying any.

## License

[MIT](LICENSE) © 2026 Ramachandra TejSrikar Reddy. The licence covers the code. Catalogue data keeps its own sources' terms, listed above.
