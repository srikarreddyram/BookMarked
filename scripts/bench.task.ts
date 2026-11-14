/**
 * Benchmark suite for PRD §5.1 (B-P2 … B-P6). Runs the app's own repository
 * functions (identical SQL) against COPIES of a built catalogue database.
 *
 *   BOOKMARKED_BENCH_DB=/path/to/bookmarked.db npm run bench
 *
 * Writes docs/BENCHMARKS.md. Timings exclude the Tauri IPC hop (~0.1–0.5 ms).
 */
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { setDb } from "../src/lib/db";
import { getWork } from "../src/lib/repo/catalogue";
import { libraryQuery, type LibraryFilters, type LibrarySort } from "../src/lib/repo/library";
import { searchWorks } from "../src/lib/repo/search";
import { distributions, generalStats, wrapped, yearStats } from "../src/lib/repo/stats";
import { nodeDb } from "../tests/helpers";

const SRC = process.env.BOOKMARKED_BENCH_DB;
const OUT = join(import.meta.dirname, "..", "bench-results");

type Row = { id: string; metric: string; target: number; n: number; p50: number; p95: number; max: number };

async function time(n: number, fn: (i: number) => Promise<unknown>) {
  const t: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = performance.now();
    await fn(i);
    t.push(performance.now() - s);
  }
  t.sort((a, b) => a - b);
  const q = (p: number) => t[Math.min(t.length - 1, Math.floor(p * t.length))];
  return { n, p50: q(0.5), p95: q(0.95), max: t[t.length - 1] };
}

function rnd(seed: number) {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}

/** Realistic query mix: title prefixes, author surnames, multi-word, typos, ISBNs. */
function queries(raw: import("node:sqlite").DatabaseSync, n: number): string[] {
  const r = rnd(7);
  const titles = raw.prepare("SELECT title FROM works ORDER BY popularity DESC LIMIT 3000").all() as { title: string }[];
  const authors = raw.prepare("SELECT name FROM authors WHERE work_count >= 2 LIMIT 2000").all() as { name: string }[];
  const isbns = raw.prepare("SELECT isbn_13 FROM editions WHERE isbn_13 IS NOT NULL LIMIT 500").all() as { isbn_13: string }[];
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const k = i % 6;
    const t = pick(titles)?.title ?? "dune";
    if (k === 0) out.push(t.slice(0, 3 + Math.floor(r() * 5))); // typing a prefix
    else if (k === 1) out.push(t.split(" ").slice(0, 3).join(" "));
    else if (k === 2) out.push((pick(authors)?.name ?? "austen").split(" ").at(-1)!);
    else if (k === 3) {
      const w = t.split(" ").find((x) => x.length > 5) ?? t;
      const j = 1 + Math.floor(r() * (w.length - 2));
      out.push(w.slice(0, j) + w[j + 1] + w[j] + w.slice(j + 2)); // transposition typo
    } else if (k === 4 && isbns.length) out.push(pick(isbns).isbn_13);
    else out.push(`${t.split(" ")[0]} ${(pick(authors)?.name ?? "").split(" ").at(-1)}`);
  }
  return out;
}

function seedLibrary(raw: import("node:sqlite").DatabaseSync, books: number, sessions: number) {
  const r = rnd(3);
  const ids = (raw.prepare(`SELECT id FROM works WHERE id NOT IN (SELECT work_id FROM personal_books) ORDER BY random() LIMIT ${books}`).all() as { id: number }[]).map((x) => x.id);
  raw.exec("BEGIN");
  const pb = raw.prepare("INSERT INTO personal_books(work_id, reading_status, date_added, total_pages, current_page, finish_date, start_date) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const rd = raw.prepare("INSERT INTO reads(personal_book_id, status, start_date, finish_date) VALUES (?, 'read', ?, ?)");
  const rt = raw.prepare("INSERT INTO personal_ratings(personal_book_id, rating) VALUES (?, ?)");
  const ss = raw.prepare("INSERT INTO reading_sessions(personal_book_id, session_date, start_page, end_page, pages_read, duration_minutes) VALUES (?, ?, 0, ?, ?, ?)");
  const statuses = ["read", "read", "read", "want_to_read", "reading", "dnf"];
  const date = () => `${2010 + Math.floor(r() * 16)}-${String(1 + Math.floor(r() * 12)).padStart(2, "0")}-${String(1 + Math.floor(r() * 28)).padStart(2, "0")}`;
  ids.forEach((id, i) => {
    const st = statuses[i % statuses.length];
    const pages = 150 + Math.floor(r() * 600);
    const f = date();
    const res = pb.run(id, st, f, pages, st === "read" ? pages : Math.floor(r() * pages), st === "read" ? f : null, f);
    const pid = Number(res.lastInsertRowid);
    if (st === "read") {
      rd.run(pid, f, f);
      rt.run(pid, 0.5 * (1 + Math.floor(r() * 10)));
    }
  });
  const pids = (raw.prepare("SELECT id FROM personal_books").all() as { id: number }[]).map((x) => x.id);
  for (let i = 0; i < sessions; i++) ss.run(pids[i % pids.length], date(), 30, 30, 20 + Math.floor(r() * 60));
  raw.exec("COMMIT");
}

/** Synthetic scale-up: clone works (with authors/subjects/editions) under altered titles, then rebuild FTS. */
function scaleTo(raw: import("node:sqlite").DatabaseSync, target: number) {
  const have = (raw.prepare("SELECT count(*) AS n FROM works").get() as { n: number }).n;
  const rounds = Math.ceil(target / have) - 1;
  raw.exec("BEGIN");
  for (let k = 1; k <= rounds; k++) {
    raw.exec(`INSERT INTO works(open_library_key, title, normalized_title, description, first_publish_year, language, primary_cover_id, page_count, popularity, catalogue_category)
      SELECT open_library_key || '-x${k}', title || ' (Volume ${k + 1})', normalized_title || ' volume ${k + 1}', description, first_publish_year, language, primary_cover_id, page_count, popularity / ${k + 1}, catalogue_category
      FROM works WHERE open_library_key NOT LIKE '%-x%' LIMIT ${Math.min(have, target - have * k)}`);
    raw.exec(`INSERT INTO work_authors(work_id, author_id, author_role, position)
      SELECT w2.id, wa.author_id, wa.author_role, wa.position FROM works w2 JOIN works w1 ON w1.open_library_key || '-x${k}' = w2.open_library_key JOIN work_authors wa ON wa.work_id = w1.id`);
    raw.exec(`INSERT INTO work_subjects(work_id, subject_id)
      SELECT w2.id, ws.subject_id FROM works w2 JOIN works w1 ON w1.open_library_key || '-x${k}' = w2.open_library_key JOIN work_subjects ws ON ws.work_id = w1.id`);
  }
  raw.exec("COMMIT");
  raw.exec(`DELETE FROM works_fts; INSERT INTO works_fts(rowid, title, subtitle, authors, series, subjects, isbns)
    SELECT w.id, w.title, coalesce(w.subtitle, ''),
      coalesce((SELECT group_concat(a.name, ' ; ') FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id), ''),
      coalesce((SELECT group_concat(s.name, ' ; ') FROM work_series ws JOIN series s ON s.id = ws.series_id WHERE ws.work_id = w.id), ''),
      coalesce((SELECT group_concat(name, ' ; ') FROM (SELECT su.name FROM work_subjects x JOIN subjects su ON su.id = x.subject_id WHERE x.work_id = w.id LIMIT 25)), ''),
      coalesce((SELECT group_concat(coalesce(e.isbn_13, '') || ' ' || coalesce(e.isbn_10, ''), ' ') FROM editions e WHERE e.work_id = w.id), '')
    FROM works w; INSERT INTO works_fts(works_fts) VALUES ('optimize'); ANALYZE;`);
}

it.skipIf(!SRC)("benchmarks", async () => {
  mkdirSync(OUT, { recursive: true });
  const rows: Row[] = [];
  const push = (id: string, metric: string, target: number, r: Awaited<ReturnType<typeof time>>) => rows.push({ id, metric, target, ...r });

  // ── B-P2 / B-P5 on the real catalogue ──
  const base = join(OUT, "bench-base.db");
  copyFileSync(SRC!, base);
  let d = nodeDb(base);
  setDb(d);
  const works = (d.raw.prepare("SELECT count(*) AS n FROM works").get() as { n: number }).n;
  const qs = queries(d.raw, 200);
  await searchWorks("warmup");
  let hits = 0;
  push("B-P2", `Search, ${works.toLocaleString()} works (200 mixed queries)`, 300, await time(qs.length, async (i) => {
    if ((await searchWorks(qs[i])).works.length) hits++;
  }));
  const hitRate = Math.round((hits / qs.length) * 100);
  const ids = (d.raw.prepare("SELECT id FROM works ORDER BY random() LIMIT 200").all() as { id: number }[]).map((x) => x.id);
  push("B-P5", "Book detail data (200 random works)", 500, await time(ids.length, (i) => getWork(ids[i])));

  // ── B-P4 / B-P6: seeded 5,000-book library, 50,000 sessions ──
  seedLibrary(d.raw, 5000, 50000);
  d.raw.exec("ANALYZE");
  const combos: [LibraryFilters, LibrarySort][] = [
    [{}, "date_added"], [{ status: "read" }, "rating"], [{ status: "read" }, "date_finished"], [{}, "title"], [{}, "author"],
    [{ yearFrom: 1900, yearTo: 1950 }, "year"], [{ ratingMin: 4 }, "community"], [{ text: "the" }, "date_added"], [{ status: "reading" }, "progress"], [{ language: "eng" }, "title"],
  ];
  push("B-P4", "Library query, 5,000 books (10 filter/sort combos ×3)", 1000, await time(30, (i) => libraryQuery(combos[i % 10][0], combos[i % 10][1])));
  push("B-P6", "Statistics (general + year + distributions), 50k sessions", 1000, await time(10, () => Promise.all([generalStats(), yearStats(2020), distributions(null)])));
  push("B-P6", "Reading Wrapped for one year", 1000, await time(10, () => wrapped(2020)));
  d.raw.close();

  // ── B-P3: synthetic 50k works ──
  const scaled = join(OUT, "bench-50k.db");
  copyFileSync(SRC!, scaled);
  d = nodeDb(scaled);
  scaleTo(d.raw, 50000);
  setDb(d);
  const works50 = (d.raw.prepare("SELECT count(*) AS n FROM works").get() as { n: number }).n;
  await searchWorks("warmup");
  push("B-P3", `Search, ${works50.toLocaleString()} works (synthetic scale-up)`, 300, await time(qs.length, (i) => searchWorks(qs[i])));
  d.raw.close();
  for (const f of [base, scaled]) for (const s of ["", "-wal", "-shm"]) rmSync(f + s, { force: true });

  const fmt = (n: number) => (n < 10 ? n.toFixed(2) : n.toFixed(1));
  const md = [
    "# Benchmarks",
    "",
    `Measured ${new Date().toISOString().slice(0, 10)} on ${cpus()[0]?.model ?? "unknown CPU"} with Node ${process.version} (built-in SQLite).`,
    "Each benchmark runs the app's own repository functions, so the SQL is exactly what the desktop app executes. The Tauri IPC hop adds roughly 0.1–0.5 ms per call and is not included.",
    "",
    "| ID | Benchmark | Runs | p50 (ms) | p95 (ms) | Max (ms) | Target (ms) | Result |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.id} | ${r.metric} | ${r.n} | ${fmt(r.p50)} | ${fmt(r.p95)} | ${fmt(r.max)} | < ${r.target} | ${r.p95 < r.target ? "PASS" : "FAIL"} |`),
    "",
    `Search hit rate on the real catalogue: ${hitRate}% of queries returned at least one result.`,
    "",
    "Query mix for search: title prefixes as typed, first three title words, author surnames, transposition typos (corrected through the vocabulary), exact ISBN-13s, and title-plus-author.",
    "",
  ].join("\n");
  writeFileSync(join(import.meta.dirname, "..", "docs", "BENCHMARKS.md"), md);
  console.log(md);
});
