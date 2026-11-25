# Bookmarked — Product Requirements Document (Engineering Edition)

| Property | Value |
|---|---|
| Version | 1.1 (engineering PRD derived from the v1.0 product brief) |
| Product | Bookmarked: a personal library for the modern reader |
| Platform | macOS desktop (Apple Silicon first, Intel via universal build) |
| Architecture | Local-first, offline-capable, single user |
| Catalogue target | ≥ 15,000 unique works at v1.0, scalable to 50,000 |
| Status tracking | Every task has an ID (`P<phase>.<n>`), a checkbox and a Definition of Done (DoD) |

The brief describes *what* Bookmarked is. This document turns it into an engineering plan with:

1. A finalised tech stack, including where and why it departs from the brief (§3).
2. Measurable benchmarks with a stated measuring method (§5).
3. A phased task list where each task has an ID and a DoD (§9).
4. Acceptance tests that map to the brief's acceptance criteria (§10).

Principle carried through every decision: **your library, your reading history, your data, your rules.**

---

## 1. Goals and non-goals

### 1.1 Goals (v1.0)
- G1. Browse and search a pre-populated, curated catalogue of at least 15,000 works, fully offline.
- G2. Track a personal library: statuses, progress, re-reads, sessions, ratings, reviews, notes, favourites, shelves and lists.
- G3. Show external community ratings **per source** (Open Library, Google Books), never blended.
- G4. Provide statistics and an annual "Wrapped" summary computed only from real user data.
- G5. Keep all personal data local, with backup, restore and export.
- G6. Look and feel like an editorial literary journal, not an admin panel.

### 1.2 Non-goals (v1.0)
Public accounts, social features, cloud profiles, public reviews, purchasing, e-book reading, subscriptions, AI-generated reviews, Goodreads scraping and telemetry. The architecture must not preclude these later; see §11.

---

## 2. Users and core jobs

The primary user is an individual reader with a growing, multi-genre history. Their core jobs:

| Job | Success looks like |
|---|---|
| J1 Find a book | Type 3+ characters and see the right work within 300 ms, offline |
| J2 Log a book | Book in library with status and dates in ≤ 3 interactions from search |
| J3 Track progress | Update the current page from Home in ≤ 2 interactions |
| J4 Reflect | Rate (half-stars), review (Markdown, spoiler flag) and add notes |
| J5 Curate | Create ordered lists via drag and drop, plus custom shelves |
| J6 Understand habits | Stats and Wrapped are accurate, never fabricated, and exportable |
| J7 Own the data | One-click backup and restore; JSON and CSV export and import |

---

## 3. Technical architecture (final)

### 3.1 Stack decisions

| Layer | Brief | Final | Rationale |
|---|---|---|---|
| Shell | Tauri 2 | **Tauri 2** (kept) | Native macOS bundle of about 10 MB versus about 150 MB for Electron, and a low memory footprint. |
| DB access | Tauri SQL plugin | **Rust `rusqlite` (bundled SQLite with FTS5) behind 3 generic commands** | The SQL plugin uses a connection pool, so `BEGIN`…`COMMIT` across separate calls is not guaranteed to hit one connection. A single serialised Rust connection gives real transactions (`db_batch`), WAL mode, the backup API and migrations at startup. The query logic stays in TypeScript. |
| Migrations | "use migrations" | **Plain SQL files in `db/migrations/`, the single source of truth** | Embedded in the Rust binary (`include_str!`), applied by the Python importer, and loaded by the TypeScript test harness. One schema, three consumers, no drift. |
| Frontend | React, TS, Vite | **React 19 + TypeScript (strict) + Vite** | As specified. |
| Styling | Tailwind + shadcn/ui | **Tailwind CSS v4 + Radix primitives in the shadcn pattern** (components owned in `src/components/ui`) | Same result as shadcn, without a CLI step. |
| Data fetching | — | **TanStack Query** | Caching, invalidation after mutations, and instant navigation back. |
| Large lists | "virtualise" | **TanStack Virtual** | Library and search stay smooth at 50k rows. |
| Charts | Recharts | **Recharts** | As specified. |
| Drag and drop | — | **dnd-kit** | Accessible, keyboard-capable list ordering. |
| Routing | — | **React Router (hash router)** | Works with Tauri's custom protocol. |
| Images | "cached" | **Custom `bmimg://` URI scheme in Rust**: serve from disk, otherwise fetch once, store and serve | Covers and portraits load lazily, are cached permanently, work offline once cached, and never block UI. No covers are bundled or redistributed. |
| Exports | image/PDF | **html-to-image** (PNG), **jsPDF** (PDF), native save dialog | Wrapped and stats export. |
| Importer | Python | **Python 3.12 via `uv`**, `httpx`, `orjson`, `rapidfuzz`, stdlib `sqlite3` | Independently executable; no dependency on the frontend. |
| Tests | — | **Vitest** (data layer on real SQLite via `node:sqlite`), **pytest** (importer), **cargo test** (backend) | The real schema and FTS5 are exercised in CI-like local runs. |

### 3.2 Process and data flow

```
┌───────────────────────────── Bookmarked.app ─────────────────────────────┐
│  React UI ── TanStack Query ── repositories (TS, SQL) ── invoke() ──┐     │
│                                                                     ▼     │
│  Rust core: db_query / db_execute / db_batch (single rusqlite conn, WAL)  │
│             migrations · backup/restore · paths · bmimg:// image cache    │
└──────────────────────────────┬────────────────────────────────────────────┘
                               │ same SQLite file, same migrations
┌──────────────────────────────┴────────────────────────────────────────────┐
│ Python importer (offline batch job)                                       │
│ OL search API (curation) + OL dumps (works/authors/editions/ratings)      │
│ + Wikidata (author facts, portraits, series, awards) + Google Books (opt) │
└───────────────────────────────────────────────────────────────────────────┘
```

### 3.3 Local storage layout
Resolved via Tauri `app_data_dir()` (macOS: `~/Library/Application Support/app.bookmarked.desktop/`):

```
database/bookmarked.db   # single SQLite DB (catalogue + personal tables)
covers/                  # cached cover JPEGs, named by Open Library cover id and size
authors/                 # cached portraits, named by URL hash
backups/                 # bookmarked-YYYYMMDD-HHMMSS.db (automatic and manual)
logs/                    # app.log (rotated)
cache/                   # misc
```
No absolute user paths are hard-coded. The importer resolves the same directory from `$HOME` and accepts `--db` to override it.

### 3.4 Separating catalogue and personal data
- Catalogue tables (`works`, `authors`, `editions`, …) are written **only** by the importer. The app writes catalogue data only for user-created "manual" works, which have `metadata_source = 'manual'`.
- Personal tables reference catalogue rows with `ON DELETE RESTRICT`, so a catalogue change can never cascade into personal data.
- The importer upserts by stable external keys (Open Library work and author keys). Internal IDs never change across re-imports, so personal references stay valid.
- The importer never issues `DELETE` or `UPDATE` against personal tables. This is enforced by a test that diffs personal tables before and after a re-import.

---

## 4. Functional requirements

Requirements carry IDs (`FR-x.y`) referenced by tasks and acceptance tests.

### 4.1 Home dashboard (FR-1)
- FR-1.1 Sections: Currently Reading (with inline progress update), Reading Goal (books and pages for the current year), Recently Finished, Recently Added, Recent Reviews, Favourite Authors, Favourite Genres, Stats snapshot.
- FR-1.2 Quick actions: Add a book (opens search), Update progress, Write a review, Create a list, View library.
- FR-1.3 Configurable: the user can show, hide and reorder sections. The configuration persists in `app_settings`.
- FR-1.4 Every section has an empty state that explains how to fill it.

### 4.2 My Library (FR-2)
- FR-2.1 Statuses: `want_to_read`, `reading`, `read`, `dnf`.
- FR-2.2 Custom shelves: create, rename, delete, assign many-to-many.
- FR-2.3 Views: Grid (covers), List (rich rows), Table (sortable columns). The last view used persists.
- FR-2.4 Filters: status, shelf, author, genre/subject, series, publication year range, language, personal rating range, external rating range, date added range, date finished range, format.
- FR-2.5 Sorts: title, author, publication year, date added, date finished, personal rating, community rating, progress. Ascending or descending.
- FR-2.6 Actions: add, remove (with confirmation; the catalogue work is kept), change status, update progress, edit personal metadata (edition, format, total pages), rate, add to list or shelf, open details. Available from a context menu and from keyboard shortcuts.
- FR-2.7 Virtualised rendering; 5,000 library rows must scroll at 60 fps.

### 4.3 Book details (FR-3)
- FR-3.1 Metadata: title, subtitle, authors with roles, description (serif typography), cover, first publish year, publisher, ISBN-10 and ISBN-13 (per edition), page count, language, subjects, series with position, edition list, external identifiers with links.
- FR-3.2 External ratings: one card per source with average, scale, count and last-updated date. A missing source is shown as "No rating data from <source>". No combined average anywhere.
- FR-3.3 Personal panel: status, start and finish dates (with date precision), progress, rating (0.5–5.0 in 0.5 steps), favourite toggle, reviews, private notes, read history (re-reads), sessions.
- FR-3.4 Actions: view author, view series, choose edition, add to list or shelf, open external page (Open Library, Google Books, Wikidata).

### 4.4 Author profiles (FR-4)
- FR-4.1 Name, portrait (with Commons attribution and licence), biography, birth and death dates, nationality, occupation, Wikidata / Open Library IDs, Wikipedia link.
- FR-4.2 Works grid with a "Group by" control (Era, Series, Your status, Your rating, None) and an "Order" control (oldest, newest, most read, title, your rating), remembered across authors. Era groups by decade and labels the author's career phase (early, middle, late, posthumous); Series groups by series in reading order with progress and a link to the series page.
- FR-4.3 Stats: works in catalogue, read by user, average personal rating, favourite works, unread count.
- FR-4.4 Multiple authors per work, with roles.

### 4.5 Series (FR-5)
- FR-5.1 Series page: name, description, authors, ordered works, each work's personal status, and completion percentage.
- FR-5.2 Reading order and publication order toggle. When reading order is missing, fall back to publication order and label it as such.
- FR-5.3 A work may belong to multiple series.
- FR-5.4 Series data comes from Wikidata (`P179` part of the series, `P1545` ordinal). The app also allows user-created series.

### 4.6 Reading diary (FR-6)
- FR-6.1 `reads` table: one row per reading of a book (re-reads supported), with start and finish dates and a **date precision** (`day`, `month`, `year`, `unknown`), so the user can log "read sometime in 2019".
- FR-6.2 Reading sessions: date, start and end page, pages read (derived), minutes, notes.
- FR-6.3 Views: chronological timeline grouped by month, and calendar (month grid with covers on finish days and session dots).
- FR-6.4 Logging a session automatically advances `current_page`. Reaching the last page offers "Mark as read".

### 4.7 Reviews and ratings (FR-7)
- FR-7.1 Rating: 0.5–5.0 in half-star steps. Clicking the left or right half of a star sets the value. Clearable.
- FR-7.2 Review editor: title, Markdown body with live preview, spoiler flag (spoiler bodies are blurred until clicked), review date, associated book and rating snapshot.
- FR-7.3 Edit and delete with confirmation. Reviews are private (local only).

### 4.8 Custom lists (FR-8)
- FR-8.1 Unlimited lists: name, description, cover (auto-collage of the first 4 covers or a chosen work's cover), created and updated timestamps.
- FR-8.2 Add from anywhere. Drag-and-drop ordering (mouse and keyboard). Positions persist.
- FR-8.3 Lists are independent of status and library: any catalogue work can be on a list.

### 4.9 Statistics (FR-9)
- FR-9.1 General: books read, pages read, currently reading, want-to-read count, average rating, distinct authors, series completed.
- FR-9.2 Per year: books and pages per year, monthly activity, average per month, top authors, top genres, highest rated.
- FR-9.3 Distributions: publication decade, author, genre, rating, length (shortest and longest), average completion time (only reads with day-precision start and finish), reading streaks (consecutive days with sessions).
- FR-9.4 No fabrication: reads with year-only precision count toward that year but not toward monthly charts, and are reported as "N books without a month". Missing page counts are excluded from page totals and disclosed.

### 4.10 Reading Wrapped (FR-10)
- FR-10.1 Year selector, limited to years with data.
- FR-10.2 Slides: total books, total pages, favourite book (highest rated, then favourite flag), most-read author, highest-rated author (at least 2 books), favourite genre, average rating, monthly chart, highlights (longest book, fastest read, first and last book of the year).
- FR-10.3 Export as PNG (per slide or a combined poster) and PDF.

### 4.11 Search and discovery (FR-11)
- FR-11.1 Local FTS5 search over title, subtitle, authors, series, subjects and ISBN (ISBN detected by pattern and matched exactly).
- FR-11.2 Instant results (debounced 120 ms), prefix matching, BM25 ranking blended with log-popularity, and typo tolerance through vocabulary-based correction ("Did you mean …").
- FR-11.3 Suggestions dropdown (top 6 works and top 3 authors), recent searches, clearable search history.
- FR-11.4 Filters (language, decade, has-rating, category) and sorts (relevance, title, year, rating, popularity).
- FR-11.5 Discovery shelves built from real metadata only: Popular Classics, Essential Mystery, Fantasy Worlds, Science Fiction, Indian Literature, Historical Fiction, Award-Winning (Wikidata `P166` awards and award subjects), Highly Rated (Bayesian-adjusted with a minimum rating count), Books by Decade. "Popular" means Open Library reading-log counts, which are stored and shown as the basis.

### 4.12 Data management (FR-12)
- FR-12.1 Manual backup (SQLite online backup API, non-blocking) to `backups/`. Optionally include the image cache as a zipped folder.
- FR-12.2 Automatic backup at launch if the last one is more than 24 hours old. Keep the last 10.
- FR-12.3 Restore from any backup file. It validates the schema, takes a safety backup of the current DB, swaps the file, and reloads.
- FR-12.4 Export: JSON (all personal data, keyed by stable Open Library work keys and ISBNs) and CSV (library, reads, reviews, lists).
- FR-12.5 Import: JSON (round-trip of FR-12.4) and CSV reading lists (title, author and/or ISBN columns; Goodreads-export compatible column names). Rows are matched by ISBN, then by exact normalised title and author. Uncertain matches are shown for confirmation and never auto-merged.
- FR-12.6 No network requests other than image fetches from covers.openlibrary.org and upload.wikimedia.org, and user-initiated metadata refresh. No telemetry.

### 4.13 Settings (FR-13)
Reading goal, theme (dark default, light optional), default library view, dashboard layout, backup settings, data folder location display, catalogue info (counts, last import, sources and attribution), keyboard shortcut reference.

---

## 5. Benchmarks (performance and quality)

Every benchmark has a measuring method. **Target** must be met for v1.0. **Stretch** is aspirational.

### 5.1 Performance

| ID | Metric | Target | Stretch | How measured |
|---|---|---|---|---|
| B-P1 | Cold launch to interactive Home (catalogue of 15k works) | < 3.0 s | < 1.5 s | Timestamp from Rust `setup` to first React effect, logged to `app.log` |
| B-P2 | Local search p95 (typical 1–3 word queries, 15k works) | < 300 ms | < 50 ms | `npm run bench`: 200 real queries against the built DB via `node:sqlite`, executing the app's exact SQL |
| B-P3 | Local search p95 at 50k works | < 300 ms | < 100 ms | Same bench against a synthetic 50k-work scale DB |
| B-P4 | Library query (filter and sort, 5,000 personal books) | < 1.0 s | < 150 ms | Bench: seeded library, 10 filter and sort combinations |
| B-P5 | Book detail data load | < 500 ms | < 50 ms | Bench: detail query bundle for 200 random works |
| B-P6 | Stats computation (5,000 reads, 50,000 sessions) | < 1.0 s | < 300 ms | Bench |
| B-P7 | Catalogue import (15k works, from local dumps) | < 60 min | < 20 min | Importer timing report |
| B-P8 | Backup of a full DB | Non-blocking UI | < 2 s | Rust backup API timing in log |
| B-P9 | Installed app bundle size (excluding DB) | < 30 MB | < 15 MB | `du` on the `.app` |

### 5.2 Catalogue quality

| ID | Metric | Target | How measured |
|---|---|---|---|
| B-C1 | Unique works | ≥ 15,000 | `SELECT COUNT(*) FROM works` |
| B-C2 | Works with ≥ 1 author | 100% | Import report |
| B-C3 | Works with a cover id | ≥ 95% | Import report |
| B-C4 | Works with a description | ≥ 60% | Import report |
| B-C5 | Works with ≥ 1 edition holding an ISBN | ≥ 85% | Import report |
| B-C6 | Works with ≥ 2 editions linked | ≥ 50% | Import report |
| B-C7 | Works with an Open Library rating | ≥ 60% | Import report |
| B-C8 | Duplicate works (same normalised title and same primary author) | < 0.5%, all flagged for review | Import report duplicate scan |
| B-C9 | Authors (of works with ≥ 3 catalogue works) with Wikidata enrichment | ≥ 70% | Import report |
| B-C10 | Category composition | Each of the 6 categories ≥ 1,500. Shortfalls are reported, not padded. | Import report |
| B-C11 | Re-import idempotency | 0 new rows and 0 personal-table changes on an identical re-run | pytest integration test |

### 5.3 Engineering quality

| ID | Metric | Target |
|---|---|---|
| B-E1 | TypeScript | `strict` with 0 errors (`tsc --noEmit`) |
| B-E2 | Data-layer tests | All repositories covered; 100% of tests passing |
| B-E3 | Importer tests | Normalisation, matching, dedupe and idempotency covered; 100% passing |
| B-E4 | Rust tests | Migrations, batch transaction rollback, backup and restore; 100% passing |
| B-E5 | Offline | All FR-1 to FR-13 features usable with networking disabled (images fall back to placeholders when uncached) |
| B-E6 | Data safety | No destructive action without confirmation; restore always creates a safety backup first |

---

## 6. Data model

The SQL source of truth is `db/migrations/*.sql`. The brief's tables are kept, with these additions (◆) and changes:

**Catalogue:** `authors` (+◆ `open_library_key` UNIQUE, `alternate_names`, `occupation`, `portrait_url`, `portrait_attribution`, `portrait_license`, `work_count`), `works` (+◆ `open_library_key` UNIQUE, `catalogue_category`, `popularity` (OL reading-log count), `want_to_read_count`, `cover_id`, `completeness`, `match_confidence`, `needs_review`, `source_url`, `normalized_title`), `work_authors`, `editions` (+◆ `format`, `title`), `series` (+◆ `wikidata_id`, `source`), `work_series`, `subjects` (+◆ `normalized`), `work_subjects`, `external_ratings` (UNIQUE `(work_id, source)`), `external_identifiers`, ◆`awards`/`work_awards`, ◆`import_runs` (provenance and reports), ◆`works_fts` (FTS5) and ◆`search_vocab`.

**Personal:** `personal_books` (UNIQUE `work_id`, +◆ `format`, `updated_at`), ◆`reads` (re-reads with date precision), `personal_ratings` (UNIQUE `personal_book_id`), `personal_reviews` (+◆ `review_date`, `rating_snapshot`), `reading_sessions`, ◆`shelves` and ◆`shelf_books`, `custom_lists` (+◆ `cover_work_id`), `custom_list_items` (UNIQUE `(list_id, work_id)`), `personal_notes`, ◆`search_history`, ◆`reading_goals`, ◆`app_settings`.

**Integrity rules:** `PRAGMA foreign_keys = ON` on every connection. Personal → catalogue foreign keys use `ON DELETE RESTRICT`. Personal → personal foreign keys use `ON DELETE CASCADE`. CHECK constraints cover statuses, rating values (`rating * 2` integral, 1–10) and date precision. Indexes cover every foreign key and every sorted or filtered column.

---

## 7. Catalogue pipeline

### 7.1 Sources and roles

| Source | Used for | Access |
|---|---|---|
| Open Library Search API | **Curation and selection**: popularity (reading-log counts), ratings average and count, subjects, languages, cover ids, author keys | ~100 paged queries, 1 request/s, cached on disk |
| Open Library dumps (works, authors, editions, ratings) | Descriptions, full subjects, author bios and dates, author Wikidata ids, editions and ISBNs, ratings recomputation | Official bulk dumps, streamed and filtered |
| Wikidata SPARQL | Author nationality, occupation, birth and death dates, Wikipedia URL, portrait (P18); series (P179/P1545); awards (P166) | Batched VALUES queries (≤ 200 ids per query), 1 request every 2 s |
| Wikimedia Commons API | Portrait licence and attribution (`extmetadata`) | Batched (50 titles per request) |
| Google Books | Optional enrichment: description gaps, page counts, publisher, average rating and count | `--google-books` flag. Respects quota. Uses an API key from env if present. Cached. |

Why the search API is used for curation: the dumps contain no popularity signal, and the brief prioritises *major, recognised* works. Reading-log counts from the API give an evidence-based selection ranking, and the dumps then supply the bulk detail.

### 7.2 Pipeline stages (`bookmarked-import <stage>`; `all` runs every stage)
1. `download`: parallel, resumable dump download.
2. `select`: run category queries and rank by reading-log count. Exclude works with no author or no cover. Dedupe by work key and by (normalised title + primary author). Assign each work to its first matching category. Fill to the target per category, then top up from the overall ranking to reach ≥ 15,000.
3. `works`: stream the works dump and keep selected keys. Extract description, subjects, subject_people/places/times, and the first-publish date.
4. `editions`: stream the editions dump and keep editions of selected works. Rank editions (has ISBN-13 > has cover > has page count > English) and keep up to 12 per work.
5. `authors`: stream the authors dump for referenced authors. Extract bio, dates, alternate names, Wikidata ID and Wikipedia URL.
6. `ratings`: aggregate the ratings dump per work (average and count). Cross-check against search API values.
7. `wikidata`: enrich authors, series and awards. `commons`: portrait licences.
8. `google` (optional): enrichment.
9. `load`: upsert everything into SQLite in one transaction per stage. Rebuild FTS and vocabulary. Compute completeness and the duplicate scan.
10. `report`: write `import-report.json` and `import-report.md` (counts, B-C metrics, flagged items).

### 7.3 Matching and deduplication rules
- Normalisation: Unicode NFKD, strip diacritics, lowercase, remove leading articles (the/a/an/le/la/el/der/die/das), drop punctuation, collapse whitespace. Author names: also "Last, First" → "First Last" and remove initials punctuation.
- Works are identified by Open Library key. Titles are **never** merged on title similarity alone.
- Potential duplicates (same normalised title and same primary author but different keys) are kept, flagged `needs_review = 1`, and listed in the report. Only the higher-popularity one is shown in discovery.
- Editions attach to works only through the dump's explicit `works` reference. ISBN collisions across works are flagged.
- Authors match Wikidata only through an explicit Open Library ID (`P648`) or a Wikidata ID from the OL record. There is no name-only matching.

### 7.4 Idempotency
Every insert is `INSERT … ON CONFLICT(open_library_key) DO UPDATE` on catalogue tables. Link tables use `INSERT OR IGNORE`. Personal tables are never touched. `import_runs` records each run.

---

## 8. Design system

- **Identity: bottle green and brass** (revised 26 Nov 2026, replacing a palette that echoed Letterboxd). Dark: `--bg #0F1F1A`, `--bg-elev #142823`, `--bg-elev-2 #1B332D`, `--text #EDE7D9` cream, `--text-muted #9DB0A6` sage, `--accent #D4A85A` brass, `--gold #E8BE62` gilt stars, `--danger #E07A5F` coral favourites, `--mist #8FC1B5` verdigris for reading and want-to-read markers. Light: cream paper `#F4EFE3` with bottle-green ink `#13241F` and accent `#1F4D40`. Wordmark and section running heads are set in italic serif (Newsreader); interface text is Inter.
- **Type.** Inter (UI) and Newsreader (serif for titles, descriptions and reviews), bundled locally so they work offline.
- **Covers are the hero.** Fixed 2:3 aspect ratio, subtle 1px inner border, hover lift and shadow. Missing covers get a generated typographic cover (title and author on a colour derived from a hash).
- **Layout.** Persistent left sidebar (Home, Search, Library, Diary, Lists, Stats, then Settings). Content max-width of 1280 px with generous whitespace.
- **Motion.** 150–200 ms ease-out transitions. `prefers-reduced-motion` is respected.
- **Keyboard.** `⌘K` search, `⌘1–6` sections, `⌘N` add book, `⌘,` settings, `?` shortcut sheet, `Esc` close. Context menus on covers.

### 8.0 Direction (revised 15 Nov 2026): catalogue-site density
The owner chose a Letterboxd-*style* direction; its structure is used, not its branding. Each page has its own layout built for its job, rather than the same stacked sections everywhere:
- **Top navigation bar** (no sidebar): wordmark, compact text nav with an active underline, search field, green **+ Log** button, account.
- **Cover walls** of small posters with a hover ring and on-cover toggles (Read / Favourite / Want to read). Stars and a status dot sit underneath; titles show on hover.
- **Home** is a two-column page: a main feed (reading now, recently finished, new from friends, reviews, up next) beside a sidebar (profile counts, goal, half-star ratings histogram, mini diary, authors, genre tags).
- **Book page** has three columns: cover with reader and edition counts | title block, description, genre pills, tabs | **action box** (Read / Favourite / Want, rating, status, review, lists) above a **Ratings** box.
- **Diary** is a log table with month blocks, day, cover, rating, favourite, re-read and review columns.
- Page titles are compact sans headings. The serif is kept for book titles and review text.

### 8.1 Anti-"AI slop" rules (hard requirement)
The UI must look designed by a person with taste: a literary magazine, not a generated SaaS template. Any screen that breaks these rules fails review.

**Banned**
- Decorative gradients, gradient text, glows, glassmorphism panels, neon accents. (Exception, by design: the cover-derived backdrop below, which is content, not decoration.)
- Emoji as icons or decoration. Sparkles ✨ and "magic" iconography.
- Rows of identical rounded "stat cards" with an icon in a tinted circle, a big number and a label (the generic dashboard).
- Every container being a card with a border, a shadow and `rounded-2xl`. Default radius is 2–4 px, and covers are square-cornered (2 px).
- Purple and indigo defaults, rainbow chart palettes, and more than one accent colour on a screen.
- Filler copy ("Unlock your reading journey!", "Supercharge…"), marketing tone, exclamation marks, and "AI" language.
- Centred hero banners with a headline, subtext and two buttons inside the app.
- Icons next to every heading and label.

**Required**
- **Typography does the hierarchy.** Serif display headings (Newsreader) at a confident size, small-caps or letter-spaced uppercase section labels (11 px, +0.08em), body text at 13–14 px. Numbers use tabular figures.
- **Covers carry the colour and the atmosphere.** Book, author, Home and Discover headers use a full-bleed backdrop made from the actual cover (blurred, tinted with its sampled dominant colour, fading into the page), and accents on those screens take the cover's tone. Covers render as physical books (spine crease, depth shadow), at large sizes in horizontally scrolling shelves. A faint paper grain sits over the whole window. The chrome stays neutral slate. Teal is used sparingly for the current state and primary actions only. Gold is used only for stars and favourites.
- **Rules, not boxes.** Sections are separated by whitespace and 1 px hairlines (`--line`), in the manner of an editorial grid. Panels are flat.
- **Real content density.** Lists read like a well-set index: title in serif, author in muted sans, year and rating aligned in columns.
- **Stats read as prose plus charts.** For example, "You read **42 books** and **13,208 pages** in 2026", in serif with emphasised figures. No KPI tile grid. Charts are monochrome teal with a muted grid.
- **Restrained motion.** Opacity and transform only, under 200 ms. No bouncing or scaling cards.
- **Empty states are one quiet line of copy plus one action.** No illustrations.
- **Hover and focus states are precise.** A cover lifts 2 px and gets an outline. Visible focus rings exist for keyboard users.

---

## 9. Delivery plan and task list

Legend: `[x]` done and verified against its DoD, `[ ]` open, `[~]` partially done (note says what is missing).

### Phase 1 — Foundation
- [x] **P1.1** Repository layout (`app` at root, `db/`, `importer/`, `docs/`), git, `.gitignore`. DoD: clean tree, documented in README.
- [x] **P1.2** Schema migrations (`db/migrations/0001_init.sql` …). DoD: applies cleanly in Rust, Python and `node:sqlite`; FTS5 available.
- [x] **P1.3** Rust core: path resolution, migrations runner, `db_query`, `db_execute`, `db_batch` (transactional), logging. DoD: cargo tests for migrations and rollback pass.
- [x] **P1.4** `bmimg://` image cache protocol. DoD: cover served from network on first request and from disk afterwards; offline miss returns 404 and the UI shows a placeholder.
- [x] **P1.5** Vite, React, TS and Tailwind scaffold with design tokens, fonts, sidebar shell and routing. DoD: `tsc` passes with 0 errors and every route renders.
- [x] **P1.6** UI kit: Button, Dialog, DropdownMenu, ContextMenu, Tabs, Select, Tooltip, Toast, StarRating, Cover, EmptyState, Skeleton. DoD: used by the feature pages.

### Phase 2 — Catalogue engine
- [x] **P2.1** Dump downloader (parallel and resumable). DoD: all four dumps downloaded and size-verified.
- [x] **P2.2** Selection via the search API, with category targets and an on-disk cache. DoD: ≥ 15,000 unique keys selected; category counts reported.
- [x] **P2.3** Works, editions and authors dump stream filters. DoD: B-C4, B-C5 and B-C6 measured.
- [x] **P2.4** Normalisation and dedupe utilities. DoD: pytest cases for articles, diacritics, "Last, First" and initials.
- [x] **P2.5** Loader with upserts, FTS rebuild and vocabulary. DoD: B-C1, B-C2 and B-C11 pass.
- [x] **P2.6** Wikidata author enrichment and Commons attribution. DoD: B-C9 measured.
- [x] **P2.7** Series and awards from Wikidata. DoD: well-known series present with order (e.g. Harry Potter, Dune, A Song of Ice and Fire).
- [x] **P2.8** Import report (JSON and Markdown). DoD: report lists every B-C metric with pass or fail.

### Phase 3 — Ratings enrichment
- [x] **P3.1** Open Library ratings (dump aggregation and search values) into `external_ratings`. DoD: B-C7 measured; scale and count stored.
- [~] **P3.2** _(built and quota-aware; Google's shared keyless quota is exhausted, so it needs a free `GOOGLE_BOOKS_API_KEY` from the owner's Google Cloud project)_ Google Books enrichment command (optional, quota-aware, cached). DoD: runs on a sample and stores ratings with source `google_books`; skips gracefully without a network connection or quota.
- [x] **P3.3** Metadata refresh: re-running the importer updates catalogue rows only. DoD: B-C11.

### Phase 4 — Personal library
- [x] **P4.1** Search page and command palette (FTS, prefix, typo correction, suggestions, history, filters, sorts). DoD: B-P2 passes.
- [x] **P4.2** Add and remove (with confirmation), status changes, progress. DoD: data-layer tests.
- [x] **P4.3** Library Grid, List and Table views with filters and sorts, virtualised. DoD: B-P4 passes.
- [x] **P4.4** Book detail page with per-source ratings, editions and identifiers. DoD: B-P5 passes.
- [x] **P4.5** Ratings (half stars), reviews (Markdown, spoilers), notes, favourites. DoD: data-layer tests; persists across restart.
- [x] **P4.6** Author profiles with stats. DoD: FR-4 complete.
- [x] **P4.7** Series pages with completion and order toggle. DoD: FR-5 complete.

### Phase 5 — Diary and lists
- [x] **P5.1** Reads (re-reads, date precision) and sessions. DoD: data-layer tests; progress auto-advances.
- [x] **P5.2** Diary timeline and calendar views. DoD: FR-6.3.
- [x] **P5.3** Custom shelves. DoD: FR-2.2.
- [x] **P5.4** Custom lists with dnd-kit ordering. DoD: order persists; tests pass.

### Phase 6 — Statistics
- [x] **P6.1** Stats queries (general, yearly, distributions, streaks, completion time). DoD: tests using a hand-computed fixture.
- [x] **P6.2** Stats page with Recharts. DoD: FR-9.
- [x] **P6.3** Reading Wrapped with PNG and PDF export. DoD: FR-10.
- [x] **P6.4** Home dashboard (configurable) and reading goals. DoD: FR-1.

### Phase 7 — Polish and release
- [x] **P7.1** Backup (manual and automatic) and restore. DoD: Rust test plus a manual check.
- [x] **P7.2** JSON and CSV export and import (including Goodreads CSV column names). DoD: round-trip test.
- [x] **P7.3** Keyboard shortcuts, context menus, loading and empty states, error boundary.
- [x] **P7.4** Bench suite (`npm run bench`) including the 50k scale test. DoD: B-P2 to B-P6 recorded in `docs/BENCHMARKS.md`.
- [x] **P7.5** Offline verification. DoD: B-E5 checklist recorded.
- [x] **P7.6** macOS packaging (`.app` and `.dmg`). DoD: B-P9; the app launches and the DB initialises.

---

## 10. Acceptance tests (mapping to the brief's §14)

| # | Brief criterion | Verification |
|---|---|---|
| A1 | Installs and runs natively on macOS | `tauri build` produces `.app` and `.dmg`; the app launches |
| A2 | SQLite DB functional | Rust and Vitest suites pass |
| A3 | ≥ 15,000 unique works | B-C1 in the import report |
| A4 | Multiple editions per work | B-C6 in the import report; detail page edition list |
| A5 | Major authors have profiles | B-C9; author route for every author |
| A6 | Covers where available | B-C3; `bmimg://` cache |
| A7 | External ratings with attribution | FR-3.2 cards show source, count and date |
| A8 | Personal ratings independent | Separate tables; test verifies an import does not touch `personal_ratings` |
| A9 | Add, edit and remove books | Data-layer tests and UI |
| A10 | Statuses | Data-layer tests |
| A11 | Reviews and notes persist | Stored in SQLite (WAL, durable); restart check |
| A12 | Series tracking | P2.7 and P4.7 |
| A13 | Custom lists | P5.4 tests |
| A14 | Stats correct | P6.1 fixture tests |
| A15 | Offline search | Search is pure local SQL; B-E5 |
| A16 | Backup and restore | P7.1 tests |
| A17 | Imports don't overwrite personal data | B-C11 test |
| A18 | Responsive at target size | B-P2 to B-P6 at 15k and 50k |

---

## 11. Future-proofing (designed for, not built)
- **Sync and companion app.** Every personal row has `updated_at`, and IDs are stable integers keyed to stable external work keys. Adding a `uuid` column and a change log later is additive.
- **Recommendations and natural-language search.** FTS and subject tables are a ready feature base. A future embeddings table can be added beside `works`.
- **Goodreads import.** The CSV importer already accepts Goodreads column names.
- **Cloud backup.** The backup file is a self-contained SQLite file, which is easy to encrypt and upload later, as an opt-in.

## 12. Licensing and attribution
- Open Library data is CC0, but attribution is requested. It is shown in Settings → About and on detail pages ("Data: Open Library").
- Cover images are fetched on demand for local personal use only. They are never bundled in the app or in backups unless the user opts in.
- Wikidata is CC0. Commons portraits are stored with `portrait_license`, `portrait_attribution` and the source URL, and shown under the portrait.
- Google Books: the API is used within its terms, with values stored with their source and timestamp.
- No third-party written reviews are stored. External review *links* only.

## 13. Risks

| Risk | Mitigation |
|---|---|
| Indian and regional literature is under-represented in Open Library | Broader queries (Indian authors, Indian-language editions, regional subjects). The shortfall is reported honestly (B-C10) and the total is topped up from other categories. |
| Google Books quota without an API key | Enrichment is optional and resumable. Open Library ratings are always present. |
| archive.org download speed | Parallel ranged downloads; resumable. |
| Rust compile time | Thin Rust layer; logic lives in TypeScript. |

---

## Addendum A — Accounts and social (v1.1)

Decision (14 Nov 2026): the owner chose real accounts with friends, reversing the v1 non-goals "public user accounts", "social networking" and "publicly shared reviews". The local-first principle stays: **the Mac is the source of truth; the server holds only what the user shares.**

### A.1 Architecture
- **`server/`**: a sync and social service (TypeScript on Node 22.6+, Hono, `scrypt` password hashing). _Revised 14 Nov 2026:_ storage moved from SQLite to **MongoDB**, so it can run on Render's free tier, which has no persistent disk, with a free MongoDB Atlas database. Deployed via `render.yaml`; a Dockerfile is kept for other hosts.
- **Client:** the app keeps working fully offline. When signed in, a background sync pushes a **snapshot of shareable data** (statuses, dates, ratings, favourites, shareable reviews, shareable lists) and pulls the friends feed. Snapshot upserts are idempotent. Deletions propagate through the full ID set. The server derives activity events (started, finished, rated, reviewed, listed) from changes.
- **Shared identity of books:** every install has the same catalogue, so works are referenced by Open Library key, with title, author and cover id carried along as a fallback for manual works.
- **Bundled catalogue:** the installer ships the catalogue database (about 36 MB compressed), seeded on first launch, so friends' copies work immediately.

### A.2 Accounts (FR-14)
- FR-14.1 Sign up with username (3–20 characters: `a–z 0–9 _`), display name, email and password (at least 10 characters). Sign in, sign out, change server URL.
- FR-14.2 Sessions are opaque random tokens. The server stores only SHA-256 hashes. Tokens expire after 30 days and can be revoked by signing out.
- FR-14.3 Delete account removes every server-side row for the user. Local data is untouched.
- FR-14.4 Authentication endpoints are rate limited (10 attempts per minute per IP and username).

### A.3 Privacy (FR-15)
- FR-15.1 Profile visibility: `private` | `friends` (default) | `public`.
- FR-15.2 Each review and each list has a visibility of `private` | `friends` (default) | `public`. Private items never leave the Mac.
- FR-15.3 Share toggles: reading activity (statuses, dates, ratings) on by default after sign-in. Notes, sessions, shelves, goals and search history are **never** uploaded.
- FR-15.4 The server returns another user's data only if (a) the item is `public`, or (b) it is `friends` and the users are accepted friends, and the owner's profile visibility allows it.

### A.4 Friends (FR-16)
- FR-16.1 Find people by username or display name. Send a friend request. The recipient accepts or declines. Either side can remove the friendship.
- FR-16.2 Feed: friends' activity (started, finished with rating, reviewed, created or updated a list), newest first, paginated.
- FR-16.3 Friend profile: counts (books read this year, total), recent activity, favourites, shared reviews and shared lists.
- FR-16.4 Book page: "Friends who read this", with each friend's status, rating and shared review.

### A.5 Benchmarks and acceptance
| ID | Check | Target |
|---|---|---|
| B-S1 | Server test suite (auth, privacy matrix, friends, sync idempotency, deletion) | 100% passing |
| B-S2 | Privacy: a non-friend never receives `friends` or `private` items | Enforced by tests |
| B-S3 | Sync of a 5,000-book library (first push) | < 3 s locally (measured: 17 ms) |
| B-S4 | App remains fully usable with the server unreachable | Manual check plus client tests |
| B-S5 | Fresh install on another Mac has the full catalogue without running the importer | Verified: 15,500 works seeded, interactive in 778 ms |

### A.6 Tasks
- [x] **S1** Server: schema, auth, sessions, rate limits, account deletion. DoD: tests.
- [x] **S2** Server: friends, privacy-checked reads, snapshot sync, event derivation, feed, profile and book-social endpoints. DoD: tests, including the privacy matrix.
- [x] **S3** Client: migration 0002 (visibility columns, sync state), API client, sync engine with offline tolerance. DoD: client tests against an in-process server.
- [x] **S4** UI: account in Settings, Friends section (feed, people, requests), friend profiles, book-page friends panel, visibility pickers on reviews and lists.
- [x] **S5** Bundled catalogue seed on first launch. DoD: B-S5.
- [x] **S6** Deployment guide and README. _(Revised 14 Nov 2026: Render blueprint + MongoDB Atlas.)_

### A.7 Upgrade privacy
Reviews and lists written before v1.1 were promised to be private. Migration 0002 keeps them **private**. Only items created afterwards default to friends-only. Users choose to share older items one by one.

---

## Addendum B — iPhone and Android, with one library everywhere (v1.2)

Decision (14 Nov 2026): the owner wants native iPhone and Android apps that show **the same library** as the Mac. This adds an **opt-in library sync**: the user's complete personal data is stored on *their own* Bookmarked server, readable only by them. Social sharing rules from Addendum A are unchanged: friends still see only what is shared.

### B.1 Platforms
- One codebase: Tauri 2 targets macOS, **iOS 16+** and **Android 8+ (API 26)** from the same Rust core and React UI.
- The full catalogue is bundled and seeded on first launch on every platform (34 MB compressed). Search and statistics stay offline-first on phones.
- Covers use the same `bmimg` cache protocol. Android serves custom schemes as `http://bmimg.localhost`.

### B.2 Mobile experience (FR-17)
- FR-17.1 Below 760 px wide the shell switches to a phone layout: a bottom tab bar (Home, Search, Library, Diary, Friends), single-column pages, full-width covers and safe-area insets.
- FR-17.2 Quick logging is one tap from the Home hero: page update, "I finished it", and rating.
- FR-17.3 **Scan a book**: the camera reads an ISBN barcode and opens the matching book.
- FR-17.4 The same dark editorial design on every platform, following the system light/dark preference.

### B.3 Library sync (FR-18)
- FR-18.1 Opt-in toggle: **"Keep my library in sync across my devices."** It requires an account. While off, nothing beyond Addendum A is uploaded.
- FR-18.2 Synced tables: personal books, reads, ratings, reviews (all visibilities), sessions, notes, shelves and shelf membership, lists and list items, reading goals. Device-local only: search history, UI settings and the account token.
- FR-18.3 Rows carry a global `uid`. Natural keys make the same fact converge across devices: a book's library entry is `pb:<book_key>`, its rating `rt:<book_key>`, list membership `<list uid>/<book_key>`, shelf membership `<shelf uid>/<book_key>`, a goal `goal:<year>`. Other rows get random UUIDs.
- FR-18.4 Conflicts resolve **last-writer-wins per row** by `updated_at`. Deletions travel as tombstones. Applying remote changes never re-triggers an upload (echo suppression).
- FR-18.5 References travel as stable keys: works by Open Library key (manual works carry title and author and are created on arrival), and child rows by their parent's `uid`.
- FR-18.6 The server stores the vault per user and returns it **only to its owner**. Changes are ordered by a server sequence, so a device pulls "everything since cursor N".

### B.4 Benchmarks and acceptance
| ID | Check | Target |
|---|---|---|
| B-M1 | Two devices converge after concurrent offline edits (add, rate, review, delete, list reorder) | Identical libraries; tests |
| B-M2 | Vault privacy: no other user, friend or not, can read any vault row | Tests |
| B-M3 | Initial library sync of 5,000 books with 50,000 sessions | < 10 s locally |
| B-M4 | iOS simulator build launches, seeds the catalogue and renders the phone layout | Screenshot |
| B-M5 | Android emulator build launches, seeds the catalogue and renders the phone layout | Screenshot |
| B-M6 | Desktop behaviour unchanged; all existing suites pass | 100% |

### B.5 Tasks
- [x] **M1** Migration 0003: `uid` and `updated_at` on synced tables, triggers maintaining them, tombstones, echo suppression.
- [x] **M2** Server vault: push (LWW) and pull (since cursor), owner-only, size limits. DoD: tests (B-M2).
- [x] **M3** Client sync engine: collect changes, map references, apply in dependency order, create manual works on arrival. DoD: two-device convergence tests (B-M1, B-M3).
- [x] **M4** Responsive phone shell and mobile polish (FR-17.1, 17.2, 17.4).
- [x] **M5** ISBN barcode scanning (FR-17.3).
- [x] **M6** iOS project, simulator build, screenshot (B-M4).
- [x] **M7** Android project, emulator build, screenshot (B-M5).
