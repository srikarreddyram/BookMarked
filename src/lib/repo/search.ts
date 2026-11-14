import { db, type SqlParam } from "../db";
import { cleanIsbn, editDistance, fold, tokenize } from "../text";
import type { WorkCard } from "../types";
import { CARD_COLUMNS, CARD_JOINS, cardsByIds } from "./catalogue";

export type SearchSort = "relevance" | "title" | "year_desc" | "year_asc" | "rating" | "popularity";

export interface SearchFilters {
  language?: string | null;
  decade?: number | null;
  category?: string | null;
  hasRating?: boolean;
  inLibrary?: boolean;
}

export interface SearchResult {
  works: WorkCard[];
  total: number;
  isbnMatch: boolean;
  correction: string | null;
}

/** FTS5 MATCH expression: every token must match, last token as a prefix. */
export function ftsQuery(q: string): string | null {
  const toks = tokenize(q).filter((t) => t.length > 0);
  if (!toks.length) return null;
  return toks
    .map((t, i) => {
      const safe = t.replace(/"/g, "");
      // Prefix-match every token of 2+ chars so partially-typed words work anywhere.
      return i === toks.length - 1 || safe.length >= 2 ? `"${safe}"*` : `"${safe}"`;
    })
    .join(" ");
}

function filterSql(f: SearchFilters): { sql: string; params: SqlParam[] } {
  const parts: string[] = [];
  const params: SqlParam[] = [];
  if (f.language) {
    parts.push("w.language = ?");
    params.push(f.language);
  }
  if (f.decade != null) {
    parts.push("w.first_publish_year BETWEEN ? AND ?");
    params.push(f.decade, f.decade + 9);
  }
  if (f.category) {
    parts.push("w.catalogue_category = ?");
    params.push(f.category);
  }
  if (f.hasRating) parts.push("er.ratings_count > 0");
  if (f.inLibrary) parts.push("pb.id IS NOT NULL");
  return { sql: parts.length ? " AND " + parts.join(" AND ") : "", params };
}

const ORDER: Record<Exclude<SearchSort, "relevance">, string> = {
  title: "w.normalized_title",
  year_desc: "w.first_publish_year IS NULL, w.first_publish_year DESC",
  year_asc: "w.first_publish_year IS NULL, w.first_publish_year",
  rating: "er.average_rating IS NULL, er.average_rating DESC, er.ratings_count DESC",
  popularity: "w.popularity DESC",
};

const CANDIDATES = 400;

export async function searchWorks(
  q: string,
  opts: { filters?: SearchFilters; sort?: SearchSort; limit?: number; offset?: number; correct?: boolean } = {},
): Promise<SearchResult> {
  const { filters = {}, sort = "relevance", limit = 40, offset = 0 } = opts;
  const isbn = cleanIsbn(q.trim());
  if (isbn) {
    const rows = await db().query<{ work_id: number }>(
      `SELECT DISTINCT work_id FROM editions WHERE isbn_13 = ? OR isbn_10 = ? LIMIT 10`,
      [isbn, isbn],
    );
    const works = await cardsByIds(rows.map((r) => r.work_id));
    return { works, total: works.length, isbnMatch: true, correction: null };
  }

  const match = ftsQuery(q);
  if (!match) return { works: [], total: 0, isbnMatch: false, correction: null };
  const f = filterSql(filters);

  // Candidate set by BM25 with column weights (title ≫ authors ≫ series > subtitle > subjects).
  const candidates = await db().query<{ id: number; score: number; popularity: number; ntitle: string }>(
    `SELECT w.id, bm25(works_fts, 10.0, 3.0, 6.0, 4.0, 1.0, 0.5) AS score, w.popularity, w.normalized_title AS ntitle
     FROM works_fts JOIN works w ON w.id = works_fts.rowid ${CARD_JOINS}
     WHERE works_fts MATCH ? ${f.sql}
     ORDER BY score LIMIT ${CANDIDATES}`,
    [match, ...f.params],
  );

  let correction: string | null = null;
  if (candidates.length < 3 && opts.correct !== false) {
    correction = await suggestCorrection(q);
    if (correction && fold(correction) !== fold(q)) {
      const corrected = await searchWorks(correction, { ...opts, correct: false });
      if (corrected.total > candidates.length) return { ...corrected, correction };
    } else {
      correction = null;
    }
  }

  let ids: number[];
  if (sort === "relevance") {
    const nq = fold(q);
    const ranked = candidates
      .map((c) => {
        // BM25 is negative (lower is better); blend with log-readership and an exact-title bonus.
        let s = -c.score + 1.4 * Math.log10(1 + c.popularity);
        if (c.ntitle === nq || c.ntitle === nq.replace(/^(the|a|an) /, "")) s += 12;
        else if (c.ntitle.startsWith(nq)) s += 4;
        return { id: c.id, s };
      })
      .sort((a, b) => b.s - a.s);
    ids = ranked.slice(offset, offset + limit).map((r) => r.id);
    return { works: await cardsByIds(ids), total: candidates.length, isbnMatch: false, correction };
  }

  const works = await db().query<WorkCard>(
    `SELECT ${CARD_COLUMNS} FROM works_fts JOIN works w ON w.id = works_fts.rowid ${CARD_JOINS}
     WHERE works_fts MATCH ? ${f.sql} ORDER BY ${ORDER[sort]} LIMIT ? OFFSET ?`,
    [match, ...f.params, limit, offset],
  );
  const total = await db().query<{ n: number }>(
    `SELECT count(*) AS n FROM works_fts JOIN works w ON w.id = works_fts.rowid ${CARD_JOINS}
     WHERE works_fts MATCH ? ${f.sql}`,
    [match, ...f.params],
  );
  return { works, total: total[0]?.n ?? 0, isbnMatch: false, correction };
}

export interface Suggestions {
  works: WorkCard[];
  authors: AuthorHit[];
}

export async function suggest(q: string): Promise<Suggestions> {
  if (!ftsQuery(q)) return { works: [], authors: [] };
  const [res, authors] = await Promise.all([searchWorks(q, { limit: 6, correct: false }), searchAuthors(q, 3, false)]);
  return { works: res.works, authors: authors.authors };
}

/** Per-token correction against the catalogue vocabulary ("did you mean"). */
export async function suggestCorrection(q: string): Promise<string | null> {
  const toks = tokenize(q);
  if (!toks.length) return null;
  let changed = false;
  const out: string[] = [];
  for (const t of toks) {
    if (t.length < 4) {
      out.push(t);
      continue;
    }
    const known = await db().query<{ n: number }>(
      `SELECT count(*) AS n FROM search_vocab WHERE term >= ? AND term < ?`,
      [t, t + "￿"],
    );
    if ((known[0]?.n ?? 0) > 0) {
      out.push(t);
      continue;
    }
    const maxD = t.length <= 5 ? 1 : 2;
    const cands = await db().query<{ term: string; freq: number }>(
      `SELECT term, freq FROM search_vocab WHERE len BETWEEN ? AND ?`,
      [t.length - maxD, t.length + maxD],
    );
    let best: { term: string; d: number; freq: number } | null = null;
    for (const c of cands) {
      const d = editDistance(t, c.term, maxD);
      if (d <= maxD && (!best || d < best.d || (d === best.d && c.freq > best.freq))) best = { term: c.term, d, freq: c.freq };
    }
    if (best) {
      out.push(best.term);
      changed = true;
    } else out.push(t);
  }
  return changed ? out.join(" ") : null;
}

export async function recordSearch(q: string): Promise<void> {
  const v = q.trim();
  if (v.length < 2) return;
  // REPLACE re-inserts with a fresh rowid, so recency is exact even within one second.
  await db().execute(`INSERT OR REPLACE INTO search_history(query, searched_at) VALUES (?, datetime('now'))`, [v]);
}

export async function recentSearches(limit = 8): Promise<string[]> {
  const rows = await db().query<{ query: string }>(
    `SELECT query FROM search_history ORDER BY id DESC LIMIT ?`,
    [limit],
  );
  return rows.map((r) => r.query);
}

export async function clearSearchHistory(): Promise<void> {
  await db().execute(`DELETE FROM search_history`);
}

export async function searchLanguages(): Promise<{ language: string; n: number }[]> {
  return db().query(
    `SELECT language, count(*) AS n FROM works WHERE language IS NOT NULL GROUP BY language HAVING n >= 20 ORDER BY n DESC LIMIT 20`,
  );
}

export interface AuthorHit {
  id: number;
  name: string;
  birth_date: string | null;
  death_date: string | null;
  nationality: string | null;
  occupation: string | null;
  portrait_url: string | null;
  photo_cover_id: number | null;
  work_count: number;
  read: number;
  in_library: number;
  top_work: string | null;
}

/**
 * Authors by name or alternate name (prefix match on every token), ranked by
 * name relevance, then catalogue presence, then the reader's own history.
 * Falls back to vocabulary-based typo correction when nothing matches.
 */
export async function searchAuthors(q: string, limit = 40, correct = true): Promise<{ authors: AuthorHit[]; correction: string | null }> {
  const match = ftsQuery(q);
  if (!match) return { authors: [], correction: null };
  const rows = await db().query<AuthorHit & { score: number }>(
    `SELECT a.id, a.name, a.birth_date, a.death_date, a.nationality, a.occupation, a.portrait_url, a.photo_cover_id, a.work_count,
       bm25(authors_fts, 10.0, 3.0) AS score,
       (SELECT count(*) FROM work_authors wa JOIN personal_books pb ON pb.work_id = wa.work_id WHERE wa.author_id = a.id AND pb.reading_status = 'read') AS read,
       (SELECT count(*) FROM work_authors wa JOIN personal_books pb ON pb.work_id = wa.work_id WHERE wa.author_id = a.id) AS in_library,
       (SELECT w.title FROM work_authors wa JOIN works w ON w.id = wa.work_id WHERE wa.author_id = a.id ORDER BY w.popularity DESC LIMIT 1) AS top_work
     FROM authors_fts JOIN authors a ON a.id = authors_fts.rowid
     WHERE authors_fts MATCH ? AND a.work_count > 0
     ORDER BY score LIMIT 200`,
    [match],
  );
  if (!rows.length && correct) {
    const fixed = await suggestCorrection(q);
    if (fixed && fold(fixed) !== fold(q)) {
      const res = await searchAuthors(fixed, limit, false);
      return { authors: res.authors, correction: res.authors.length ? fixed : null };
    }
  }
  const nq = fold(q);
  const ranked = rows
    .map((r) => {
      const name = fold(r.name);
      let s = -r.score + 2.2 * Math.log10(1 + r.work_count) + 1.5 * Math.log10(1 + r.in_library);
      if (name === nq) s += 12;
      else if (name.split(" ").some((part) => part === nq)) s += 6;
      return { r, s };
    })
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map(({ r }) => {
      const { score: _score, ...hit } = r;
      return hit;
    });
  return { authors: ranked, correction: null };
}
