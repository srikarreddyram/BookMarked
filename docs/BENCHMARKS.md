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
