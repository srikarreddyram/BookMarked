# Benchmarks

Measured 2026-11-13 on Apple M5 with Node v24.18.0 (built-in SQLite).
Each benchmark runs the app's own repository functions, so the SQL is exactly what the desktop app executes. The Tauri IPC hop adds roughly 0.1–0.5 ms per call and is not included.

| ID | Benchmark | Runs | p50 (ms) | p95 (ms) | Max (ms) | Target (ms) | Result |
|---|---|---|---|---|---|---|---|
| B-P2 | Search, 15,500 works (200 mixed queries) | 200 | 0.17 | 11.8 | 14.8 | < 300 | PASS |
| B-P5 | Book detail data (200 random works) | 200 | 0.19 | 0.28 | 0.47 | < 500 | PASS |
| B-P4 | Library query, 5,000 books (10 filter/sort combos ×3) | 30 | 14.7 | 28.9 | 31.6 | < 1000 | PASS |
| B-P6 | Statistics (general + year + distributions), 50k sessions | 10 | 51.1 | 53.0 | 53.0 | < 1000 | PASS |
| B-P6 | Reading Wrapped for one year | 10 | 12.9 | 13.4 | 13.4 | < 1000 | PASS |
| B-P3 | Search, 50,000 works (synthetic scale-up) | 200 | 0.40 | 12.5 | 20.6 | < 300 | PASS |

Search hit rate on the real catalogue: 86% of queries returned at least one result.

Query mix for search: title prefixes as typed, first three title words, author surnames, transposition typos (corrected through the vocabulary), exact ISBN-13s, and title-plus-author.

## Offline verification (B-E5 / P7.5)

Run 14 Nov 2026.

**Packaged app, fresh install, all network blocked.** `HOME` pointed at an empty folder; `HTTP_PROXY`, `HTTPS_PROXY` and `ALL_PROXY` set to a dead proxy:
- The bundled catalogue was seeded and the schema migrated to v2.
- Interactive after 593 ms.
- 0 network fetches succeeded and no errors were logged.

**UI with no network and no server.** Dev backend with `BOOKMARKED_OFFLINE=1`, no social server running, empty image cache:

| Screen | Result |
|---|---|
| Home | Works |
| Search, including typo correction | Works |
| Discover | Works |
| Book page | Works |
| Statistics | Works |
| Covers | Fall back to generated designs |
| Friends | Shows "Can't reach the server… You can keep using Bookmarked offline" |

**Automated:** the `social.test.ts` test "an unreachable server never breaks local use (B-S4)" checks that sync reports `offline` and the account stays signed in.

## Mobile (B-M4, B-M5)

Measured 14 Nov 2026 with **debug builds** (unoptimised; release builds are faster).

| Device | First launch (seeds the 15,500-book catalogue) | Normal launch | Result |
|---|---|---|---|
| iPhone 17 Pro simulator, iOS 27.2 | 8.0 s | 2.0 s | PASS (< 3 s) |
| Pixel emulator, Android 16 (arm64) | 1.4 s | 1.2 s | PASS (< 3 s) |

Both platforms:
- seed the full catalogue on first launch
- migrate to schema v3
- render the phone layout with bottom tabs and safe-area insets
- fetch and cache real covers (Android verifies TLS against bundled Mozilla roots)

Library sync convergence (B-M1) and the 55,000-row initial sync in 3.9 s (B-M3) are covered by `tests/vault.test.ts`.
