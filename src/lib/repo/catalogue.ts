import { db, one, placeholders, type SqlParam } from "../db";
import { normalizeAuthor, normalizeTitle } from "../text";
import type { AuthorWork } from "../authorGroups";
import type { AuthorDetail, Edition, ExternalRating, SeriesRef, WorkCard, WorkDetail } from "../types";

/**
 * Columns for WorkCard. Authors are aggregated in a correlated subquery so the
 * outer query stays one row per work.
 */
export const CARD_COLUMNS = `
  w.id, w.title, w.subtitle, w.first_publish_year, w.primary_cover_id, w.page_count, w.popularity,
  (SELECT group_concat(a.name, ' ; ') FROM (SELECT a.name FROM work_authors wa JOIN authors a ON a.id = wa.author_id
     WHERE wa.work_id = w.id ORDER BY wa.position) a) AS authors,
  (SELECT group_concat(wa.author_id) FROM (SELECT author_id FROM work_authors WHERE work_id = w.id ORDER BY position) wa) AS author_ids,
  er.average_rating AS ol_rating, er.ratings_count AS ol_count,
  pb.id AS personal_book_id, pb.reading_status, pr.rating, pb.is_favourite`;

export const CARD_JOINS = `
  LEFT JOIN external_ratings er ON er.work_id = w.id AND er.source = 'openlibrary'
  LEFT JOIN personal_books pb ON pb.work_id = w.id
  LEFT JOIN personal_ratings pr ON pr.personal_book_id = pb.id`;

export async function cardsByIds(ids: number[]): Promise<WorkCard[]> {
  if (!ids.length) return [];
  const rows = await db().query<WorkCard>(
    `SELECT ${CARD_COLUMNS} FROM works w ${CARD_JOINS} WHERE w.id IN (${placeholders(ids.length)})`,
    ids,
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is WorkCard => !!r);
}

export async function getWork(id: number): Promise<WorkDetail | undefined> {
  const work = await one<Omit<WorkDetail, "authors" | "editions" | "subjects" | "series" | "ratings" | "awards" | "identifiers">>(
    `SELECT id, open_library_key, title, subtitle, description, first_publish_year, language, languages, primary_cover_id,
            page_count, edition_count, catalogue_category, popularity, want_to_read_count, source_url, metadata_source,
            metadata_updated_at, needs_review, review_reason
     FROM works WHERE id = ?`,
    [id],
  );
  if (!work) return undefined;
  const d = db();
  const [authors, editions, subjects, series, ratings, awards, identifiers] = await Promise.all([
    d.query<WorkDetail["authors"][number]>(
      `SELECT a.id, a.name, wa.author_role AS role FROM work_authors wa JOIN authors a ON a.id = wa.author_id
       WHERE wa.work_id = ? ORDER BY wa.position`,
      [id],
    ),
    d.query<Edition>(
      `SELECT id, open_library_id, google_books_id, title, isbn_10, isbn_13, publisher, publication_date, page_count,
              language, format, cover_id
       FROM editions WHERE work_id = ?
       ORDER BY (isbn_13 IS NOT NULL) DESC, (cover_id IS NOT NULL) DESC, (language = 'eng') DESC, id`,
      [id],
    ),
    d.query<WorkDetail["subjects"][number]>(
      `SELECT s.id, s.name, s.kind FROM work_subjects ws JOIN subjects s ON s.id = ws.subject_id
       WHERE ws.work_id = ?
       ORDER BY s.kind = 'subject' DESC, (SELECT count(*) FROM work_subjects x WHERE x.subject_id = s.id) DESC, s.id`,
      [id],
    ),
    d.query<SeriesRef>(
      `SELECT s.id, s.name, ws.reading_order, ws.publication_order,
              (SELECT count(*) FROM work_series x WHERE x.series_id = s.id) AS total
       FROM work_series ws JOIN series s ON s.id = ws.series_id WHERE ws.work_id = ?`,
      [id],
    ),
    d.query<ExternalRating>(
      `SELECT source, average_rating, ratings_count, rating_scale, source_url, updated_at
       FROM external_ratings WHERE work_id = ? ORDER BY source`,
      [id],
    ),
    d.query<{ name: string; year: number | null }>(
      `SELECT a.name, wa.year FROM work_awards wa JOIN awards a ON a.id = wa.award_id WHERE wa.work_id = ?
       ORDER BY wa.year`,
      [id],
    ),
    d.query<{ source: string; external_id: string }>(
      `SELECT source, external_id FROM external_identifiers WHERE entity_type = 'work' AND entity_id = ?`,
      [id],
    ),
  ]);
  return { ...work, authors, editions, subjects, series, ratings, awards, identifiers };
}

export async function getAuthor(id: number): Promise<AuthorDetail | undefined> {
  return one<AuthorDetail>(`SELECT * FROM authors WHERE id = ?`, [id]);
}

export async function authorWorks(authorId: number): Promise<AuthorWork[]> {
  return db().query<AuthorWork>(
    `SELECT ${CARD_COLUMNS}, ws.series_id, s.name AS series_name, coalesce(ws.reading_order, ws.publication_order) AS series_order
     FROM work_authors x JOIN works w ON w.id = x.work_id ${CARD_JOINS}
     LEFT JOIN work_series ws ON ws.work_id = w.id AND ws.series_id = (SELECT min(series_id) FROM work_series WHERE work_id = w.id)
     LEFT JOIN series s ON s.id = ws.series_id
     WHERE x.author_id = ?
     ORDER BY w.first_publish_year IS NULL, w.first_publish_year, w.title`,
    [authorId],
  );
}

export interface AuthorStats {
  in_catalogue: number;
  read: number;
  avg_rating: number | null;
  unread: number;
}

export async function authorStats(authorId: number): Promise<AuthorStats> {
  return (await one<AuthorStats>(
    `SELECT count(*) AS in_catalogue,
            sum(pb.reading_status = 'read') AS read,
            round(avg(pr.rating), 2) AS avg_rating,
            sum(pb.id IS NULL OR pb.reading_status != 'read') AS unread
     FROM work_authors wa JOIN works w ON w.id = wa.work_id
     LEFT JOIN personal_books pb ON pb.work_id = w.id
     LEFT JOIN personal_ratings pr ON pr.personal_book_id = pb.id
     WHERE wa.author_id = ?`,
    [authorId],
  ))!;
}

export async function getSeries(id: number) {
  const series = await one<{ id: number; name: string; description: string | null; wikidata_id: string | null; source: string }>(
    `SELECT id, name, description, wikidata_id, source FROM series WHERE id = ?`,
    [id],
  );
  if (!series) return undefined;
  const works = await db().query<WorkCard & { reading_order: number | null; publication_order: number | null }>(
    `SELECT ${CARD_COLUMNS}, ws.reading_order, ws.publication_order
     FROM work_series ws JOIN works w ON w.id = ws.work_id ${CARD_JOINS}
     WHERE ws.series_id = ?
     ORDER BY coalesce(ws.reading_order, 1e9), ws.publication_order`,
    [id],
  );
  const authors = await db().query<{ id: number; name: string; n: number }>(
    `SELECT a.id, a.name, count(*) AS n FROM work_series ws JOIN work_authors wa ON wa.work_id = ws.work_id AND wa.position = 0
     JOIN authors a ON a.id = wa.author_id WHERE ws.series_id = ? GROUP BY a.id ORDER BY n DESC LIMIT 3`,
    [id],
  );
  const read = works.filter((w) => w.reading_status === "read").length;
  return { ...series, works, authors, read, completion: works.length ? read / works.length : 0 };
}

/** Discovery shelves: every shelf is a query over real imported metadata. */
export type ShelfKind =
  | "popular-classics"
  | "essential-mystery"
  | "fantasy-worlds"
  | "science-fiction"
  | "indian-literature"
  | "historical-fiction"
  | "award-winning"
  | "highly-rated"
  | `decade-${number}`;

export const DISCOVERY: { kind: ShelfKind; title: string; basis: string }[] = [
  { kind: "popular-classics", title: "Popular classics", basis: "Classic literature, ranked by Open Library reading-log count" },
  { kind: "essential-mystery", title: "Essential mystery", basis: "Mystery & thrillers, ranked by Open Library reading-log count" },
  { kind: "fantasy-worlds", title: "Fantasy worlds", basis: "Works with fantasy subjects, ranked by readership" },
  { kind: "science-fiction", title: "Science fiction", basis: "Works with science-fiction subjects, ranked by readership" },
  { kind: "indian-literature", title: "Indian literature", basis: "Indian & regional literature, ranked by readership" },
  { kind: "historical-fiction", title: "Historical fiction", basis: "Works with the subject “historical fiction”" },
  { kind: "award-winning", title: "Award-winning", basis: "Awards recorded on Wikidata (P166)" },
  { kind: "highly-rated", title: "Highly rated", basis: "Bayesian-adjusted Open Library rating, minimum 25 ratings" },
];

function subjectFilter(like: string[]): { sql: string; params: SqlParam[] } {
  return {
    sql: `w.id IN (SELECT ws.work_id FROM work_subjects ws JOIN subjects s ON s.id = ws.subject_id
                   WHERE ${like.map(() => "s.normalized LIKE ?").join(" OR ")})`,
    params: like,
  };
}

export async function discoveryShelf(kind: ShelfKind, limit = 24, offset = 0): Promise<WorkCard[]> {
  let where = "1";
  let params: SqlParam[] = [];
  let order = "w.popularity DESC";
  if (kind === "popular-classics") where = "w.catalogue_category = 'classics'";
  else if (kind === "essential-mystery") where = "w.catalogue_category = 'mystery'";
  else if (kind === "indian-literature") where = "w.catalogue_category = 'indian'";
  else if (kind === "fantasy-worlds") ({ sql: where, params } = subjectFilter(["fantasy%", "fantasy fiction%"]));
  else if (kind === "science-fiction") ({ sql: where, params } = subjectFilter(["science fiction%"]));
  else if (kind === "historical-fiction") ({ sql: where, params } = subjectFilter(["historical fiction%"]));
  else if (kind === "award-winning") {
    where = "w.id IN (SELECT work_id FROM work_awards)";
  } else if (kind === "highly-rated") {
    // Bayesian average with prior m=3.7 (approximate catalogue mean), C=25.
    where = "er.ratings_count >= 25";
    order = "(er.average_rating * er.ratings_count + 3.7 * 25) / (er.ratings_count + 25) DESC";
  } else if (kind.startsWith("decade-")) {
    const start = Number(kind.slice(7));
    where = "w.first_publish_year BETWEEN ? AND ?";
    params = [start, start + 9];
  }
  return db().query<WorkCard>(
    `SELECT ${CARD_COLUMNS} FROM works w ${CARD_JOINS}
     WHERE ${where} AND w.needs_review = 0
     ORDER BY ${order} LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
}

export async function decades(): Promise<{ decade: number; n: number }[]> {
  return db().query(
    `SELECT (first_publish_year / 10) * 10 AS decade, count(*) AS n FROM works
     WHERE first_publish_year IS NOT NULL AND first_publish_year > 1000
     GROUP BY decade HAVING n >= 5 ORDER BY decade`,
  );
}

export async function catalogueCounts() {
  return (await one<{ works: number; authors: number; editions: number; series: number; last_import: string | null }>(
    `SELECT (SELECT count(*) FROM works) AS works, (SELECT count(*) FROM authors) AS authors,
            (SELECT count(*) FROM editions) AS editions, (SELECT count(*) FROM series) AS series,
            (SELECT max(finished_at) FROM import_runs) AS last_import`,
  ))!;
}

export async function subjectWorks(subjectId: number, limit = 60): Promise<{ name: string; works: WorkCard[] }> {
  const s = await one<{ name: string }>(`SELECT name FROM subjects WHERE id = ?`, [subjectId]);
  const works = await db().query<WorkCard>(
    `SELECT ${CARD_COLUMNS} FROM work_subjects x JOIN works w ON w.id = x.work_id ${CARD_JOINS}
     WHERE x.subject_id = ? ORDER BY w.popularity DESC LIMIT ?`,
    [subjectId, limit],
  );
  return { name: s?.name ?? "Subject", works };
}

/** Books not in the catalogue can be added manually; they are indexed for search too. */
export async function createManualWork(input: {
  title: string;
  author: string;
  year?: number | null;
  pages?: number | null;
  isbn?: string | null;
}): Promise<number> {
  const normAuthor = normalizeAuthor(input.author);
  const existing = await one<{ id: number }>(
    `SELECT id FROM authors WHERE normalized_name = ? ORDER BY work_count DESC LIMIT 1`,
    [normAuthor],
  );
  const res = await db().batch([
    {
      sql: `INSERT INTO works(title, normalized_title, first_publish_year, page_count, metadata_source, completeness)
            VALUES (?, ?, ?, ?, 'manual', 0)`,
      params: [input.title.trim(), normalizeTitle(input.title), input.year ?? null, input.pages ?? null],
    },
    {
      // No-op when the author already exists (keeps statement indexes stable for $ref).
      sql: `INSERT INTO authors(name, normalized_name, metadata_source)
            SELECT ?, ?, 'manual' WHERE ? = 0`,
      params: [input.author.trim(), normAuthor, existing ? 1 : 0],
    },
    {
      sql: `INSERT INTO work_authors(work_id, author_id, author_role, position) VALUES (?, ?, 'author', 0)`,
      params: [{ $ref: 0 }, existing ? existing.id : { $ref: 1 }],
    },
    {
      sql: `INSERT INTO editions(work_id, isbn_13, isbn_10, page_count) VALUES (?, ?, ?, ?)`,
      params: [
        { $ref: 0 },
        input.isbn && input.isbn.length === 13 ? input.isbn : null,
        input.isbn && input.isbn.length === 10 ? input.isbn : null,
        input.pages ?? null,
      ],
    },
    {
      sql: `INSERT INTO works_fts(rowid, title, subtitle, authors, series, subjects, isbns) VALUES (?, ?, '', ?, '', '', ?)`,
      params: [{ $ref: 0 }, input.title.trim(), input.author.trim(), input.isbn ?? ""],
    },
  ]);
  if (!existing) {
    await db().execute(`INSERT INTO authors_fts(rowid, name, alternate_names) VALUES (?, ?, '')`, [
      res[1].last_insert_id,
      input.author.trim(),
    ]);
  }
  return res[0].last_insert_id;
}

/** Works sharing the most specific subject headings with this one, weighted by readership. */
export async function similarWorks(workId: number, limit = 14): Promise<WorkCard[]> {
  return db().query<WorkCard>(
    `WITH mine AS (
       SELECT ws.subject_id FROM work_subjects ws
       WHERE ws.work_id = ? AND (SELECT count(*) FROM work_subjects x WHERE x.subject_id = ws.subject_id) BETWEEN 3 AND 1500
     ), scored AS (
       SELECT ws.work_id, count(*) AS overlap FROM work_subjects ws JOIN mine USING (subject_id)
       WHERE ws.work_id != ? GROUP BY ws.work_id HAVING overlap >= 2
     )
     SELECT ${CARD_COLUMNS} FROM scored s JOIN works w ON w.id = s.work_id ${CARD_JOINS}
     WHERE w.id NOT IN (SELECT work_id FROM work_authors WHERE author_id IN (SELECT author_id FROM work_authors WHERE work_id = ?))
     ORDER BY s.overlap * s.overlap * (w.popularity + 200) DESC LIMIT ?`,
    [workId, workId, workId, limit],
  );
}

/** A well-regarded, well-described work, chosen deterministically per day. */
export async function spotlight(day: number): Promise<(WorkCard & { description: string }) | undefined> {
  const pool = await db().query<{ id: number }>(
    `SELECT w.id FROM works w JOIN external_ratings er ON er.work_id = w.id AND er.source = 'openlibrary'
     WHERE er.ratings_count >= 40 AND er.average_rating >= 3.9 AND length(w.description) > 280 AND w.primary_cover_id IS NOT NULL
     ORDER BY w.id`,
  );
  if (!pool.length) return undefined;
  const id = pool[(day * 7919) % pool.length].id;
  return one(`SELECT ${CARD_COLUMNS}, w.description FROM works w ${CARD_JOINS} WHERE w.id = ?`, [id]);
}
