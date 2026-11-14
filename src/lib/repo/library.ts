import { db, one, placeholders, type SqlParam, type Statement } from "../db";
import type { BookFormat, DatePrecision, Note, PersonalBook, Read, ReadingStatus, Review, Session, Shelf, WorkCard } from "../types";
import { CARD_COLUMNS } from "./catalogue";

export const today = () => new Date().toISOString().slice(0, 10);

// ───────────────────────── personal book lifecycle ─────────────────────────

export async function getPersonalBook(workId: number): Promise<PersonalBook | undefined> {
  return one<PersonalBook>(
    `SELECT pb.*, pr.rating FROM personal_books pb LEFT JOIN personal_ratings pr ON pr.personal_book_id = pb.id
     WHERE pb.work_id = ?`,
    [workId],
  );
}

async function defaultPages(workId: number): Promise<number | null> {
  const r = await one<{ p: number | null }>(
    `SELECT coalesce(w.page_count, (SELECT page_count FROM editions e WHERE e.work_id = w.id AND page_count IS NOT NULL
       ORDER BY (language = 'eng') DESC LIMIT 1)) AS p FROM works w WHERE w.id = ?`,
    [workId],
  );
  return r?.p ?? null;
}

export interface AddOptions {
  date?: string | null;
  precision?: DatePrecision;
}

/** Adds a work to the library. Status side effects mirror setStatus. Idempotent. */
export async function addToLibrary(workId: number, status: ReadingStatus = "want_to_read", opts: AddOptions = {}): Promise<number> {
  const existing = await getPersonalBook(workId);
  if (existing) {
    if (existing.reading_status !== status) await setStatus(existing.id, status, opts);
    return existing.id;
  }
  const pages = await defaultPages(workId);
  const date = opts.date ?? today();
  const precision = opts.precision ?? "day";
  const stmts: Statement[] = [
    {
      sql: `INSERT INTO personal_books(work_id, reading_status, total_pages, start_date, finish_date, current_page)
            VALUES (?, ?, ?, ?, ?, ?)`,
      params: [
        workId,
        status,
        pages,
        status === "reading" ? date : null,
        status === "read" ? (precision === "unknown" ? null : date) : null,
        status === "read" && pages ? pages : 0,
      ],
    },
  ];
  if (status === "reading") {
    stmts.push({
      sql: `INSERT INTO reads(personal_book_id, status, start_date, start_date_precision) VALUES (?, 'reading', ?, ?)`,
      params: [{ $ref: 0 }, date, precision],
    });
  } else if (status === "read" || status === "dnf") {
    stmts.push({
      sql: `INSERT INTO reads(personal_book_id, status, start_date_precision, finish_date, finish_date_precision)
            VALUES (?, ?, 'unknown', ?, ?)`,
      params: [{ $ref: 0 }, status, precision === "unknown" ? null : date, precision],
    });
  }
  const res = await db().batch(stmts);
  return res[0].last_insert_id;
}

export async function removeFromLibrary(personalBookId: number): Promise<void> {
  // Cascades to reads, ratings, reviews, sessions, notes and shelves; the catalogue work is untouched.
  await db().execute(`DELETE FROM personal_books WHERE id = ?`, [personalBookId]);
}

async function openRead(pbId: number): Promise<Read | undefined> {
  return one<Read>(`SELECT * FROM reads WHERE personal_book_id = ? AND status = 'reading' ORDER BY id DESC LIMIT 1`, [pbId]);
}

/**
 * Status transitions keep the reads history consistent:
 *  → reading : opens a new read (unless one is open)
 *  → read/dnf: closes the open read, or records a completed read
 *  → want_to_read: history is kept untouched
 */
export async function setStatus(pbId: number, status: ReadingStatus, opts: AddOptions = {}): Promise<void> {
  const date = opts.date ?? today();
  const precision = opts.precision ?? "day";
  const finish = precision === "unknown" ? null : date;
  const open = await openRead(pbId);
  const stmts: Statement[] = [];
  if (status === "reading") {
    if (!open) {
      stmts.push({
        sql: `INSERT INTO reads(personal_book_id, status, start_date, start_date_precision) VALUES (?, 'reading', ?, ?)`,
        params: [pbId, date, precision],
      });
    }
    stmts.push({
      sql: `UPDATE personal_books SET reading_status = 'reading', start_date = coalesce(?, start_date), finish_date = NULL,
              current_page = CASE WHEN reading_status = 'read' THEN 0 ELSE current_page END, updated_at = datetime('now')
            WHERE id = ?`,
      params: [open ? null : date, pbId],
    });
  } else if (status === "read" || status === "dnf") {
    if (open) {
      stmts.push({
        sql: `UPDATE reads SET status = ?, finish_date = ?, finish_date_precision = ?, updated_at = datetime('now') WHERE id = ?`,
        params: [status, finish, precision, open.id],
      });
    } else {
      stmts.push({
        sql: `INSERT INTO reads(personal_book_id, status, start_date_precision, finish_date, finish_date_precision)
              VALUES (?, ?, 'unknown', ?, ?)`,
        params: [pbId, status, finish, precision],
      });
    }
    stmts.push({
      sql: `UPDATE personal_books SET reading_status = ?, finish_date = ?,
              current_page = CASE WHEN ? = 'read' AND total_pages IS NOT NULL THEN total_pages ELSE current_page END,
              updated_at = datetime('now')
            WHERE id = ?`,
      params: [status, finish, status, pbId],
    });
  } else {
    stmts.push({
      sql: `UPDATE personal_books SET reading_status = 'want_to_read', updated_at = datetime('now') WHERE id = ?`,
      params: [pbId],
    });
  }
  await db().batch(stmts);
}

/** Sets the current page; logs a session for the pages advanced. Returns true when the book is finished. */
export async function updateProgress(
  pbId: number,
  page: number,
  opts: { minutes?: number | null; notes?: string | null; date?: string } = {},
): Promise<{ finished: boolean }> {
  const pb = await one<{ current_page: number; total_pages: number | null; reading_status: ReadingStatus }>(
    `SELECT current_page, total_pages, reading_status FROM personal_books WHERE id = ?`,
    [pbId],
  );
  if (!pb) throw new Error("Book not in library");
  const target = Math.max(0, pb.total_pages ? Math.min(page, pb.total_pages) : page);
  const stmts: Statement[] = [
    {
      sql: `UPDATE personal_books SET current_page = ?, updated_at = datetime('now') WHERE id = ?`,
      params: [target, pbId],
    },
  ];
  if (target !== pb.current_page || opts.minutes) {
    stmts.push({
      sql: `INSERT INTO reading_sessions(personal_book_id, session_date, start_page, end_page, pages_read, duration_minutes, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [pbId, opts.date ?? today(), pb.current_page, target, Math.max(0, target - pb.current_page), opts.minutes ?? null, opts.notes ?? null],
    });
  }
  await db().batch(stmts);
  if (pb.reading_status === "want_to_read" && target > 0) await setStatus(pbId, "reading", { date: opts.date });
  return { finished: !!pb.total_pages && target >= pb.total_pages };
}

export async function setRating(pbId: number, rating: number | null): Promise<void> {
  if (rating == null) {
    await db().execute(`DELETE FROM personal_ratings WHERE personal_book_id = ?`, [pbId]);
    return;
  }
  if (rating < 0.5 || rating > 5 || Math.round(rating * 2) !== rating * 2) throw new Error("Ratings are 0.5–5 in half-star steps");
  await db().execute(
    `INSERT INTO personal_ratings(personal_book_id, rating) VALUES (?, ?)
     ON CONFLICT(personal_book_id) DO UPDATE SET rating = excluded.rating, updated_at = datetime('now')`,
    [pbId, rating],
  );
}

/** Rating a work that isn't in the library adds it as Read (Letterboxd behaviour). */
export async function rateWork(workId: number, rating: number | null): Promise<void> {
  let pb = await getPersonalBook(workId);
  if (!pb) {
    if (rating == null) return;
    await addToLibrary(workId, "read", { precision: "unknown" });
    pb = await getPersonalBook(workId);
  }
  await setRating(pb!.id, rating);
}

export async function setFavourite(pbId: number, fav: boolean): Promise<void> {
  await db().execute(`UPDATE personal_books SET is_favourite = ?, updated_at = datetime('now') WHERE id = ?`, [fav ? 1 : 0, pbId]);
}

export async function updatePersonalMeta(
  pbId: number,
  patch: { selected_edition_id?: number | null; format?: BookFormat | null; total_pages?: number | null; date_added?: string },
): Promise<void> {
  const sets: string[] = [];
  const params: SqlParam[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    sets.push(`${k} = ?`);
    params.push(v as SqlParam);
  }
  if (!sets.length) return;
  if (patch.selected_edition_id) {
    // Adopt the edition's page count unless the user set one explicitly.
    if (patch.total_pages === undefined) {
      sets.push(`total_pages = coalesce((SELECT page_count FROM editions WHERE id = ?), total_pages)`);
      params.push(patch.selected_edition_id);
    }
  }
  await db().execute(`UPDATE personal_books SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ?`, [...params, pbId]);
}

// ───────────────────────── library listing ─────────────────────────

export type LibrarySort =
  | "date_added"
  | "title"
  | "author"
  | "year"
  | "date_finished"
  | "rating"
  | "community"
  | "progress";

export interface LibraryFilters {
  status?: ReadingStatus | null;
  shelfId?: number | null;
  authorId?: number | null;
  subjectId?: number | null;
  seriesId?: number | null;
  yearFrom?: number | null;
  yearTo?: number | null;
  language?: string | null;
  ratingMin?: number | null;
  ratingMax?: number | null;
  communityMin?: number | null;
  addedFrom?: string | null;
  addedTo?: string | null;
  finishedFrom?: string | null;
  finishedTo?: string | null;
  format?: BookFormat | null;
  favourites?: boolean;
  text?: string | null;
}

export interface LibraryRow extends WorkCard {
  date_added: string;
  start_date: string | null;
  finish_date: string | null;
  current_page: number;
  total_pages: number | null;
  format: BookFormat | null;
  language: string | null;
}

const LIB_ORDER: Record<LibrarySort, string> = {
  date_added: "pb.date_added",
  title: "w.normalized_title",
  author: "(SELECT a.normalized_name FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id ORDER BY wa.position LIMIT 1)",
  year: "w.first_publish_year",
  date_finished: "pb.finish_date",
  rating: "pr.rating",
  community: "er.average_rating",
  progress: "CASE WHEN pb.total_pages > 0 THEN CAST(pb.current_page AS REAL) / pb.total_pages ELSE 0 END",
};

export async function libraryQuery(filters: LibraryFilters = {}, sort: LibrarySort = "date_added", desc = true): Promise<LibraryRow[]> {
  const where: string[] = ["1"];
  const params: SqlParam[] = [];
  const add = (sql: string, ...p: SqlParam[]) => {
    where.push(sql);
    params.push(...p);
  };
  const f = filters;
  if (f.status) add("pb.reading_status = ?", f.status);
  if (f.shelfId) add("pb.id IN (SELECT personal_book_id FROM shelf_books WHERE shelf_id = ?)", f.shelfId);
  if (f.authorId) add("w.id IN (SELECT work_id FROM work_authors WHERE author_id = ?)", f.authorId);
  if (f.subjectId) add("w.id IN (SELECT work_id FROM work_subjects WHERE subject_id = ?)", f.subjectId);
  if (f.seriesId) add("w.id IN (SELECT work_id FROM work_series WHERE series_id = ?)", f.seriesId);
  if (f.yearFrom != null) add("w.first_publish_year >= ?", f.yearFrom);
  if (f.yearTo != null) add("w.first_publish_year <= ?", f.yearTo);
  if (f.language) add("w.language = ?", f.language);
  if (f.ratingMin != null) add("pr.rating >= ?", f.ratingMin);
  if (f.ratingMax != null) add("pr.rating <= ?", f.ratingMax);
  if (f.communityMin != null) add("er.average_rating >= ?", f.communityMin);
  if (f.addedFrom) add("pb.date_added >= ?", f.addedFrom);
  if (f.addedTo) add("pb.date_added <= ? || ' 23:59:59'", f.addedTo);
  if (f.finishedFrom) add("pb.finish_date >= ?", f.finishedFrom);
  if (f.finishedTo) add("pb.finish_date <= ?", f.finishedTo);
  if (f.format) add("pb.format = ?", f.format);
  if (f.favourites) add("pb.is_favourite = 1");
  if (f.text) {
    const like = `%${f.text.toLowerCase()}%`;
    add(
      "(lower(w.title) LIKE ? OR w.id IN (SELECT wa.work_id FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE lower(a.name) LIKE ?))",
      like,
      like,
    );
  }
  const dir = desc ? "DESC" : "ASC";
  // NULLs always last regardless of direction.
  const order = `${LIB_ORDER[sort]} IS NULL, ${LIB_ORDER[sort]} ${dir}, pb.id DESC`;
  return db().query<LibraryRow>(
    `SELECT ${CARD_COLUMNS}, pb.date_added, pb.start_date, pb.finish_date, pb.current_page, pb.total_pages, pb.format, w.language
     FROM personal_books pb JOIN works w ON w.id = pb.work_id
     LEFT JOIN external_ratings er ON er.work_id = w.id AND er.source = 'openlibrary'
     LEFT JOIN personal_ratings pr ON pr.personal_book_id = pb.id
     WHERE ${where.join(" AND ")}
     ORDER BY ${order}`,
    params,
  );
}

export async function libraryCounts(): Promise<Record<ReadingStatus | "all" | "favourites", number>> {
  const r = await one<Record<string, number>>(
    `SELECT count(*) AS "all", sum(reading_status='want_to_read') AS want_to_read, sum(reading_status='reading') AS reading,
            sum(reading_status='read') AS read, sum(reading_status='dnf') AS dnf, sum(is_favourite) AS favourites
     FROM personal_books`,
  );
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(r ?? {})) out[k] = v ?? 0;
  return out as Record<ReadingStatus | "all" | "favourites", number>;
}

/** Values present in the library, for filter menus. */
export async function libraryFacets() {
  const d = db();
  const [authors, subjects, series, languages, years] = await Promise.all([
    d.query<{ id: number; name: string; n: number }>(
      `SELECT a.id, a.name, count(*) AS n FROM personal_books pb JOIN work_authors wa ON wa.work_id = pb.work_id AND wa.position = 0
       JOIN authors a ON a.id = wa.author_id GROUP BY a.id ORDER BY n DESC, a.name LIMIT 200`,
    ),
    d.query<{ id: number; name: string; n: number }>(
      `SELECT s.id, s.name, count(*) AS n FROM personal_books pb JOIN work_subjects ws ON ws.work_id = pb.work_id
       JOIN subjects s ON s.id = ws.subject_id WHERE s.kind = 'subject' GROUP BY s.id HAVING n >= 1 ORDER BY n DESC LIMIT 60`,
    ),
    d.query<{ id: number; name: string; n: number }>(
      `SELECT s.id, s.name, count(*) AS n FROM personal_books pb JOIN work_series ws ON ws.work_id = pb.work_id
       JOIN series s ON s.id = ws.series_id GROUP BY s.id ORDER BY n DESC, s.name LIMIT 100`,
    ),
    d.query<{ language: string; n: number }>(
      `SELECT w.language, count(*) AS n FROM personal_books pb JOIN works w ON w.id = pb.work_id
       WHERE w.language IS NOT NULL GROUP BY w.language ORDER BY n DESC`,
    ),
    d.query<{ min: number | null; max: number | null }>(
      `SELECT min(w.first_publish_year) AS min, max(w.first_publish_year) AS max FROM personal_books pb JOIN works w ON w.id = pb.work_id`,
    ),
  ]);
  return { authors, subjects, series, languages, years: years[0] };
}

// ───────────────────────── reads ─────────────────────────

export async function readsFor(pbId: number): Promise<Read[]> {
  return db().query<Read>(
    `SELECT * FROM reads WHERE personal_book_id = ? ORDER BY coalesce(finish_date, start_date, created_at) DESC, id DESC`,
    [pbId],
  );
}

export async function logRead(
  pbId: number,
  read: Omit<Read, "id" | "personal_book_id">,
): Promise<number> {
  const r = await db().execute(
    `INSERT INTO reads(personal_book_id, status, start_date, start_date_precision, finish_date, finish_date_precision)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [pbId, read.status, read.start_date, read.start_date_precision, read.finish_date, read.finish_date_precision],
  );
  await syncBookFromReads(pbId);
  return r.last_insert_id;
}

export async function updateRead(id: number, read: Omit<Read, "id" | "personal_book_id">): Promise<void> {
  const row = await one<{ personal_book_id: number }>(`SELECT personal_book_id FROM reads WHERE id = ?`, [id]);
  await db().execute(
    `UPDATE reads SET status = ?, start_date = ?, start_date_precision = ?, finish_date = ?, finish_date_precision = ?,
       updated_at = datetime('now') WHERE id = ?`,
    [read.status, read.start_date, read.start_date_precision, read.finish_date, read.finish_date_precision, id],
  );
  if (row) await syncBookFromReads(row.personal_book_id);
}

export async function deleteRead(id: number): Promise<void> {
  const row = await one<{ personal_book_id: number }>(`SELECT personal_book_id FROM reads WHERE id = ?`, [id]);
  await db().execute(`DELETE FROM reads WHERE id = ?`, [id]);
  if (row) await syncBookFromReads(row.personal_book_id);
}

/** personal_books.start/finish/status mirror the most recent read. */
async function syncBookFromReads(pbId: number): Promise<void> {
  const latest = await one<Read>(
    `SELECT * FROM reads WHERE personal_book_id = ?
     ORDER BY (status = 'reading') DESC, coalesce(finish_date, start_date, '0000') DESC, id DESC LIMIT 1`,
    [pbId],
  );
  if (!latest) return;
  await db().execute(
    `UPDATE personal_books SET reading_status = ?, start_date = ?, finish_date = ?, updated_at = datetime('now') WHERE id = ?`,
    [latest.status, latest.start_date, latest.finish_date, pbId],
  );
}

// ───────────────────────── reviews, notes, sessions ─────────────────────────

export async function reviewsFor(pbId: number): Promise<Review[]> {
  return db().query<Review>(`SELECT * FROM personal_reviews WHERE personal_book_id = ? ORDER BY review_date DESC, id DESC`, [pbId]);
}

export async function saveReview(
  pbId: number,
  r: { id?: number; title: string | null; review_body: string; contains_spoilers: boolean; review_date: string; visibility?: "private" | "friends" | "public" },
): Promise<number> {
  const rating = await one<{ rating: number }>(`SELECT rating FROM personal_ratings WHERE personal_book_id = ?`, [pbId]);
  if (r.id) {
    await db().execute(
      `UPDATE personal_reviews SET title = ?, review_body = ?, contains_spoilers = ?, review_date = ?, rating_snapshot = ?,
         visibility = coalesce(?, visibility), updated_at = datetime('now') WHERE id = ?`,
      [r.title, r.review_body, r.contains_spoilers ? 1 : 0, r.review_date, rating?.rating ?? null, r.visibility ?? null, r.id],
    );
    return r.id;
  }
  const res = await db().execute(
    `INSERT INTO personal_reviews(personal_book_id, title, review_body, contains_spoilers, review_date, rating_snapshot, visibility)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [pbId, r.title, r.review_body, r.contains_spoilers ? 1 : 0, r.review_date, rating?.rating ?? null, r.visibility ?? "friends"],
  );
  return res.last_insert_id;
}

export async function deleteReview(id: number): Promise<void> {
  await db().execute(`DELETE FROM personal_reviews WHERE id = ?`, [id]);
}

export interface ReviewWithWork extends Review {
  work_id: number;
  title_work: string;
  authors: string | null;
  primary_cover_id: number | null;
  rating: number | null;
}

export async function recentReviews(limit = 6): Promise<ReviewWithWork[]> {
  return db().query<ReviewWithWork>(
    `SELECT r.*, w.id AS work_id, w.title AS title_work, w.primary_cover_id, pr.rating,
       (SELECT group_concat(a.name, ' ; ') FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id) AS authors
     FROM personal_reviews r JOIN personal_books pb ON pb.id = r.personal_book_id JOIN works w ON w.id = pb.work_id
     LEFT JOIN personal_ratings pr ON pr.personal_book_id = pb.id
     ORDER BY r.review_date DESC, r.id DESC LIMIT ?`,
    [limit],
  );
}

export async function notesFor(pbId: number): Promise<Note[]> {
  return db().query<Note>(`SELECT * FROM personal_notes WHERE personal_book_id = ? ORDER BY created_at DESC, id DESC`, [pbId]);
}

export async function addNote(pbId: number, note: string): Promise<void> {
  await db().execute(`INSERT INTO personal_notes(personal_book_id, note) VALUES (?, ?)`, [pbId, note]);
}

export async function updateNote(id: number, note: string): Promise<void> {
  await db().execute(`UPDATE personal_notes SET note = ?, updated_at = datetime('now') WHERE id = ?`, [note, id]);
}

export async function deleteNote(id: number): Promise<void> {
  await db().execute(`DELETE FROM personal_notes WHERE id = ?`, [id]);
}

export async function sessionsFor(pbId: number): Promise<Session[]> {
  return db().query<Session>(`SELECT * FROM reading_sessions WHERE personal_book_id = ? ORDER BY session_date DESC, id DESC`, [pbId]);
}

export async function deleteSession(id: number): Promise<void> {
  await db().execute(`DELETE FROM reading_sessions WHERE id = ?`, [id]);
}

// ───────────────────────── shelves ─────────────────────────

export async function shelves(): Promise<Shelf[]> {
  return db().query<Shelf>(
    `SELECT s.id, s.name, s.color, (SELECT count(*) FROM shelf_books sb WHERE sb.shelf_id = s.id) AS count
     FROM shelves s ORDER BY s.name COLLATE NOCASE`,
  );
}

export async function createShelf(name: string): Promise<number> {
  return (await db().execute(`INSERT INTO shelves(name) VALUES (?)`, [name.trim()])).last_insert_id;
}

export async function renameShelf(id: number, name: string): Promise<void> {
  await db().execute(`UPDATE shelves SET name = ? WHERE id = ?`, [name.trim(), id]);
}

export async function deleteShelf(id: number): Promise<void> {
  await db().execute(`DELETE FROM shelves WHERE id = ?`, [id]);
}

export async function shelvesFor(pbId: number): Promise<number[]> {
  return (await db().query<{ shelf_id: number }>(`SELECT shelf_id FROM shelf_books WHERE personal_book_id = ?`, [pbId])).map(
    (r) => r.shelf_id,
  );
}

export async function setShelf(pbId: number, shelfId: number, on: boolean): Promise<void> {
  await db().execute(
    on
      ? `INSERT OR IGNORE INTO shelf_books(shelf_id, personal_book_id) VALUES (?, ?)`
      : `DELETE FROM shelf_books WHERE shelf_id = ? AND personal_book_id = ?`,
    [shelfId, pbId],
  );
}

// ───────────────────────── dashboard helpers ─────────────────────────

export async function currentlyReading(): Promise<LibraryRow[]> {
  return libraryQuery({ status: "reading" }, "date_added", true);
}

export async function recentlyFinished(limit = 8): Promise<LibraryRow[]> {
  return (await libraryQuery({ status: "read" }, "date_finished", true)).slice(0, limit);
}

export async function recentlyAdded(limit = 8): Promise<LibraryRow[]> {
  return (await libraryQuery({}, "date_added", true)).slice(0, limit);
}

export async function statusForWorks(workIds: number[]): Promise<Map<number, ReadingStatus>> {
  if (!workIds.length) return new Map();
  const rows = await db().query<{ work_id: number; reading_status: ReadingStatus }>(
    `SELECT work_id, reading_status FROM personal_books WHERE work_id IN (${placeholders(workIds.length)})`,
    workIds,
  );
  return new Map(rows.map((r) => [r.work_id, r.reading_status]));
}
