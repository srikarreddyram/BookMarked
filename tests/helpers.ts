import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Db, ExecResult, SqlParam } from "../src/lib/db";
import { setDb } from "../src/lib/db";

const MIGRATIONS = join(import.meta.dirname, "..", "db", "migrations");

const bind = (p: SqlParam[] = []) => p.map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v)) as (string | number | null)[];

/** Node's built-in SQLite implementing the app's Db interface, with real migrations applied. */
export function nodeDb(path = ":memory:"): Db & { raw: DatabaseSync } {
  const raw = new DatabaseSync(path);
  raw.exec("PRAGMA foreign_keys = ON");
  const version = (raw.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  files.forEach((f, i) => {
    if (i + 1 <= version) return;
    raw.exec("BEGIN");
    raw.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
    raw.exec(`PRAGMA user_version = ${i + 1}`);
    raw.exec("COMMIT");
  });
  const exec = (sql: string, params?: SqlParam[]): ExecResult => {
    const r = raw.prepare(sql).run(...bind(params));
    return { changes: Number(r.changes), last_insert_id: Number(r.lastInsertRowid) };
  };
  return {
    raw,
    async query<T>(sql: string, params?: SqlParam[]) {
      return raw.prepare(sql).all(...bind(params)) as T[];
    },
    async execute(sql, params) {
      return exec(sql, params);
    },
    async batch(statements) {
      raw.exec("BEGIN");
      try {
        const results: ExecResult[] = [];
        for (const st of statements) {
          const params = (st.params ?? []).map((p) =>
            p && typeof p === "object" && "$ref" in p ? results[p.$ref].last_insert_id : p,
          );
          results.push(exec(st.sql, params));
        }
        raw.exec("COMMIT");
        return results;
      } catch (e) {
        raw.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

/** Same FTS/vocab rebuild the importer performs (importer/bookmarked_importer/load.py). */
export function rebuildSearch(raw: DatabaseSync) {
  raw.exec(`DELETE FROM works_fts;
    INSERT INTO works_fts(rowid, title, subtitle, authors, series, subjects, isbns)
    SELECT w.id, w.title, coalesce(w.subtitle, ''),
      coalesce((SELECT group_concat(a.name, ' ; ') FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id), ''),
      coalesce((SELECT group_concat(s.name, ' ; ') FROM work_series ws JOIN series s ON s.id = ws.series_id WHERE ws.work_id = w.id), ''),
      coalesce((SELECT group_concat(su.name, ' ; ') FROM work_subjects wsu JOIN subjects su ON su.id = wsu.subject_id WHERE wsu.work_id = w.id), ''),
      coalesce((SELECT group_concat(coalesce(e.isbn_13, '') || ' ' || coalesce(e.isbn_10, ''), ' ') FROM editions e WHERE e.work_id = w.id), '')
    FROM works w;
    DELETE FROM authors_fts;
    INSERT INTO authors_fts(rowid, name, alternate_names) SELECT id, name, '' FROM authors;`);
  const freq = new Map<string, number>();
  const add = (text: string, w: number) => {
    for (const t of text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/)) {
      if (t.length >= 3 && !/^\d+$/.test(t)) freq.set(t, (freq.get(t) ?? 0) + w);
    }
  };
  for (const r of raw.prepare("SELECT title, popularity FROM works").all() as { title: string; popularity: number }[]) add(r.title, 1 + Math.min(Math.floor(r.popularity / 100), 50));
  for (const r of raw.prepare("SELECT name, work_count FROM authors").all() as { name: string; work_count: number }[]) add(r.name, 1 + r.work_count);
  raw.exec("DELETE FROM search_vocab");
  const ins = raw.prepare("INSERT INTO search_vocab(term, freq, len) VALUES (?, ?, ?)");
  for (const [t, f] of freq) ins.run(t, f, t.length);
}

/** A small but realistic catalogue. Work ids are 1..N in the order below. */
export function seedCatalogue(raw: DatabaseSync) {
  const authors: [string, string, string][] = [
    ["OL1A", "Frank Herbert", "frank herbert"],
    ["OL2A", "Agatha Christie", "agatha christie"],
    ["OL3A", "R. K. Narayan", "r k narayan"],
    ["OL4A", "Jane Austen", "jane austen"],
  ];
  const insA = raw.prepare("INSERT INTO authors(open_library_key, name, normalized_name, work_count) VALUES (?, ?, ?, 0)");
  for (const a of authors) insA.run(...a);
  const works: [string, string, number, number, number, string, number][] = [
    // key, title, year, pages, popularity, category, author_id
    ["OL1W", "Dune", 1965, 412, 9000, "speculative", 1],
    ["OL2W", "Dune Messiah", 1969, 256, 3000, "speculative", 1],
    ["OL3W", "Children of Dune", 1976, 444, 2000, "speculative", 1],
    ["OL4W", "Murder on the Orient Express", 1934, 256, 8000, "mystery", 2],
    ["OL5W", "The Murder of Roger Ackroyd", 1926, 312, 4000, "mystery", 2],
    ["OL6W", "The Guide", 1958, 220, 900, "indian", 3],
    ["OL7W", "Malgudi Days", 1943, 246, 1200, "indian", 3],
    ["OL8W", "Pride and Prejudice", 1813, 432, 12000, "classics", 4],
    ["OL9W", "Emma", 1815, 474, 3500, "classics", 4],
  ];
  const insW = raw.prepare(`INSERT INTO works(open_library_key, title, normalized_title, first_publish_year, page_count, popularity,
    catalogue_category, primary_cover_id, language) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'eng')`);
  const insWA = raw.prepare("INSERT INTO work_authors(work_id, author_id, position) VALUES (?, ?, 0)");
  works.forEach(([key, title, year, pages, pop, cat, aid], i) => {
    insW.run(key, title, title.toLowerCase().replace(/^the /, ""), year, pages, pop, cat, 1000 + i);
    insWA.run(i + 1, aid);
  });
  raw.exec("UPDATE authors SET work_count = (SELECT count(*) FROM work_authors WHERE author_id = authors.id)");
  raw.exec(`INSERT INTO editions(work_id, open_library_id, isbn_13, isbn_10, page_count, language) VALUES
    (1, 'OL10M', '9780441172719', '0441172717', 535, 'eng'), (1, 'OL11M', NULL, NULL, 600, 'fre'),
    (4, 'OL40M', '9780062693662', NULL, 274, 'eng')`);
  raw.exec(`INSERT INTO series(name, wikidata_id) VALUES ('Dune', 'Q1'), ('Hercule Poirot', 'Q2');
    INSERT INTO work_series(work_id, series_id, reading_order, publication_order) VALUES (1,1,1,1),(2,1,2,2),(3,1,3,3),(4,2,10,1),(5,2,4,2);`);
  raw.exec(`INSERT INTO subjects(name, normalized) VALUES ('Science fiction', 'science fiction'), ('Detective and mystery stories', 'detective and mystery stories'), ('Fiction', 'fiction');
    INSERT INTO work_subjects VALUES (1,1),(2,1),(3,1),(4,2),(5,2),(1,3),(4,3),(8,3);`);
  raw.exec(`INSERT INTO external_ratings(work_id, source, average_rating, ratings_count, rating_scale) VALUES
    (1, 'openlibrary', 4.3, 500, 5), (4, 'openlibrary', 4.1, 300, 5), (8, 'openlibrary', 4.2, 800, 5), (1, 'google_books', 4.0, 1200, 5)`);
  rebuildSearch(raw);
}

export function setupDb() {
  const d = nodeDb();
  seedCatalogue(d.raw);
  setDb(d);
  return d;
}
