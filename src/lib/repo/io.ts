import { db, one } from "../db";
import { cleanIsbn, normalizeAuthor, normalizeTitle } from "../text";
import type { DatePrecision, ReadingStatus, WorkCard } from "../types";
import { createManualWork } from "./catalogue";
import { addToLibrary, getPersonalBook, setRating } from "./library";
import { searchWorks } from "./search";

// ───────────────────────── JSON export / import ─────────────────────────

export interface ExportWorkRef {
  ol_key: string | null;
  title: string;
  authors: string[];
  isbn_13: string | null;
}

export interface ExportFile {
  format: "bookmarked-export";
  version: 1;
  exported_at: string;
  books: (ExportWorkRef & {
    status: ReadingStatus;
    format: string | null;
    date_added: string;
    current_page: number;
    total_pages: number | null;
    is_favourite: boolean;
    rating: number | null;
    shelves: string[];
    reads: { status: string; start_date: string | null; start_date_precision: DatePrecision; finish_date: string | null; finish_date_precision: DatePrecision }[];
    reviews: { title: string | null; body: string; contains_spoilers: boolean; review_date: string; created_at: string }[];
    notes: { note: string; created_at: string }[];
    sessions: { session_date: string; start_page: number | null; end_page: number | null; pages_read: number | null; duration_minutes: number | null; notes: string | null }[];
  })[];
  lists: { name: string; description: string | null; is_ranked: boolean; created_at: string; items: (ExportWorkRef & { position: number; note: string | null })[] }[];
  goals: { year: number; target_books: number | null; target_pages: number | null }[];
}

async function workRef(workId: number): Promise<ExportWorkRef> {
  const w = await one<{ ol: string | null; title: string; authors: string | null; isbn: string | null }>(
    `SELECT w.open_library_key AS ol, w.title,
       (SELECT group_concat(a.name, ' ; ') FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id) AS authors,
       (SELECT isbn_13 FROM editions e WHERE e.work_id = w.id AND isbn_13 IS NOT NULL ORDER BY (e.id = pb.selected_edition_id) DESC LIMIT 1) AS isbn
     FROM works w LEFT JOIN personal_books pb ON pb.work_id = w.id WHERE w.id = ?`,
    [workId],
  );
  return { ol_key: w?.ol ?? null, title: w?.title ?? "", authors: w?.authors?.split(" ; ") ?? [], isbn_13: w?.isbn ?? null };
}

export async function exportJson(): Promise<ExportFile> {
  const d = db();
  const books = await d.query<{
    id: number; work_id: number; reading_status: ReadingStatus; format: string | null; date_added: string;
    current_page: number; total_pages: number | null; is_favourite: number; rating: number | null;
  }>(`SELECT pb.*, pr.rating FROM personal_books pb LEFT JOIN personal_ratings pr ON pr.personal_book_id = pb.id ORDER BY pb.id`);
  const out: ExportFile = { format: "bookmarked-export", version: 1, exported_at: new Date().toISOString(), books: [], lists: [], goals: [] };
  for (const b of books) {
    const [ref, reads, reviews, notes, sessions, shelves] = await Promise.all([
      workRef(b.work_id),
      d.query<ExportFile["books"][number]["reads"][number]>(
        `SELECT status, start_date, start_date_precision, finish_date, finish_date_precision FROM reads WHERE personal_book_id = ? ORDER BY id`, [b.id]),
      d.query<{ title: string | null; review_body: string; contains_spoilers: number; review_date: string; created_at: string }>(
        `SELECT title, review_body, contains_spoilers, review_date, created_at FROM personal_reviews WHERE personal_book_id = ? ORDER BY id`, [b.id]),
      d.query<{ note: string; created_at: string }>(`SELECT note, created_at FROM personal_notes WHERE personal_book_id = ? ORDER BY id`, [b.id]),
      d.query<ExportFile["books"][number]["sessions"][number]>(
        `SELECT session_date, start_page, end_page, pages_read, duration_minutes, notes FROM reading_sessions WHERE personal_book_id = ? ORDER BY id`, [b.id]),
      d.query<{ name: string }>(`SELECT s.name FROM shelf_books sb JOIN shelves s ON s.id = sb.shelf_id WHERE sb.personal_book_id = ?`, [b.id]),
    ]);
    out.books.push({
      ...ref,
      status: b.reading_status,
      format: b.format,
      date_added: b.date_added,
      current_page: b.current_page,
      total_pages: b.total_pages,
      is_favourite: !!b.is_favourite,
      rating: b.rating,
      shelves: shelves.map((s) => s.name),
      reads,
      reviews: reviews.map((r) => ({ title: r.title, body: r.review_body, contains_spoilers: !!r.contains_spoilers, review_date: r.review_date, created_at: r.created_at })),
      notes,
      sessions,
    });
  }
  const lists = await d.query<{ id: number; name: string; description: string | null; is_ranked: number; created_at: string }>(
    `SELECT id, name, description, is_ranked, created_at FROM custom_lists ORDER BY id`,
  );
  for (const l of lists) {
    const items = await d.query<{ work_id: number; position: number; note: string | null }>(
      `SELECT work_id, position, note FROM custom_list_items WHERE list_id = ? ORDER BY position`, [l.id]);
    out.lists.push({
      name: l.name, description: l.description, is_ranked: !!l.is_ranked, created_at: l.created_at,
      items: await Promise.all(items.map(async (i) => ({ ...(await workRef(i.work_id)), position: i.position, note: i.note }))),
    });
  }
  out.goals = await d.query(`SELECT year, target_books, target_pages FROM reading_goals ORDER BY year`);
  return out;
}

/** Resolve a reference to a catalogue work by exact identifiers only; create a manual work as last resort. */
async function resolveWork(ref: ExportWorkRef, createIfMissing: boolean): Promise<number | null> {
  if (ref.ol_key) {
    const w = await one<{ id: number }>(`SELECT id FROM works WHERE open_library_key = ?`, [ref.ol_key]);
    if (w) return w.id;
  }
  if (ref.isbn_13) {
    const w = await one<{ work_id: number }>(`SELECT work_id FROM editions WHERE isbn_13 = ? LIMIT 1`, [ref.isbn_13]);
    if (w) return w.work_id;
  }
  const exact = await exactTitleAuthor(ref.title, ref.authors[0] ?? "");
  if (exact) return exact;
  if (!createIfMissing) return null;
  return createManualWork({ title: ref.title, author: ref.authors[0] ?? "Unknown", isbn: ref.isbn_13 });
}

async function exactTitleAuthor(title: string, author: string): Promise<number | null> {
  if (!title) return null;
  const rows = await db().query<{ id: number }>(
    `SELECT w.id FROM works w JOIN work_authors wa ON wa.work_id = w.id JOIN authors a ON a.id = wa.author_id
     WHERE w.normalized_title = ? AND a.normalized_name = ? ORDER BY w.popularity DESC LIMIT 2`,
    [normalizeTitle(title), normalizeAuthor(author)],
  );
  // Same normalised title AND same author: identical identity; when the catalogue holds
  // flagged split-work duplicates, the most-read record wins.
  return rows[0]?.id ?? null;
}

export interface ImportSummary {
  added: number;
  skipped_existing: number;
  created_manual: number;
  lists: number;
}

export async function importJson(file: ExportFile): Promise<ImportSummary> {
  if (file?.format !== "bookmarked-export") throw new Error("Not a Bookmarked export file");
  const summary: ImportSummary = { added: 0, skipped_existing: 0, created_manual: 0, lists: 0 };
  const shelfIds = new Map<string, number>();
  for (const b of file.books) {
    const before = await one<{ n: number }>(`SELECT count(*) AS n FROM works WHERE metadata_source = 'manual'`);
    const workId = (await resolveWork(b, true))!;
    const after = await one<{ n: number }>(`SELECT count(*) AS n FROM works WHERE metadata_source = 'manual'`);
    if ((after?.n ?? 0) > (before?.n ?? 0)) summary.created_manual++;
    if (await getPersonalBook(workId)) {
      summary.skipped_existing++;
      continue;
    }
    const stmts = [
      {
        sql: `INSERT INTO personal_books(work_id, reading_status, format, date_added, current_page, total_pages, is_favourite,
                start_date, finish_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [workId, b.status, b.format, b.date_added, b.current_page, b.total_pages, b.is_favourite ? 1 : 0,
          b.reads.at(-1)?.start_date ?? null, b.reads.at(-1)?.finish_date ?? null],
      },
      ...b.reads.map((r) => ({
        sql: `INSERT INTO reads(personal_book_id, status, start_date, start_date_precision, finish_date, finish_date_precision) VALUES (?, ?, ?, ?, ?, ?)`,
        params: [{ $ref: 0 }, r.status, r.start_date, r.start_date_precision, r.finish_date, r.finish_date_precision],
      })),
      ...b.reviews.map((r) => ({
        sql: `INSERT INTO personal_reviews(personal_book_id, title, review_body, contains_spoilers, review_date, rating_snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [{ $ref: 0 }, r.title, r.body, r.contains_spoilers ? 1 : 0, r.review_date, b.rating, r.created_at],
      })),
      ...b.notes.map((n) => ({
        sql: `INSERT INTO personal_notes(personal_book_id, note, created_at) VALUES (?, ?, ?)`,
        params: [{ $ref: 0 }, n.note, n.created_at],
      })),
      ...b.sessions.map((s) => ({
        sql: `INSERT INTO reading_sessions(personal_book_id, session_date, start_page, end_page, pages_read, duration_minutes, notes) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [{ $ref: 0 }, s.session_date, s.start_page, s.end_page, s.pages_read, s.duration_minutes, s.notes],
      })),
      ...(b.rating != null
        ? [{ sql: `INSERT INTO personal_ratings(personal_book_id, rating) VALUES (?, ?)`, params: [{ $ref: 0 }, b.rating] }]
        : []),
    ];
    const res = await db().batch(stmts);
    const pbId = res[0].last_insert_id;
    for (const name of b.shelves) {
      let sid = shelfIds.get(name);
      if (!sid) {
        await db().execute(`INSERT OR IGNORE INTO shelves(name) VALUES (?)`, [name]);
        sid = (await one<{ id: number }>(`SELECT id FROM shelves WHERE name = ?`, [name]))!.id;
        shelfIds.set(name, sid);
      }
      await db().execute(`INSERT OR IGNORE INTO shelf_books(shelf_id, personal_book_id) VALUES (?, ?)`, [sid, pbId]);
    }
    summary.added++;
  }
  for (const l of file.lists) {
    const res = await db().execute(`INSERT INTO custom_lists(name, description, is_ranked, created_at) VALUES (?, ?, ?, ?)`, [
      l.name, l.description, l.is_ranked ? 1 : 0, l.created_at,
    ]);
    let pos = 0;
    for (const item of l.items) {
      const wid = await resolveWork(item, true);
      if (wid) {
        await db().execute(`INSERT OR IGNORE INTO custom_list_items(list_id, work_id, position, note) VALUES (?, ?, ?, ?)`, [
          res.last_insert_id, wid, pos++, item.note,
        ]);
      }
    }
    summary.lists++;
  }
  for (const g of file.goals ?? []) {
    await db().execute(
      `INSERT INTO reading_goals(year, target_books, target_pages) VALUES (?, ?, ?) ON CONFLICT(year) DO NOTHING`,
      [g.year, g.target_books, g.target_pages],
    );
  }
  return summary;
}

// ───────────────────────── CSV ─────────────────────────

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows.filter((r) => r.some((v) => v.trim()));
  if (!header) return [];
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(rows: Record<string, unknown>[], columns: string[]): string {
  return [columns.join(","), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(","))].join("\n") + "\n";
}

export async function exportLibraryCsv(): Promise<string> {
  const rows = await db().query<Record<string, unknown>>(
    `SELECT w.title AS "Title",
       (SELECT group_concat(a.name, ' ; ') FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id) AS "Author",
       (SELECT isbn_13 FROM editions e WHERE e.work_id = w.id AND isbn_13 IS NOT NULL ORDER BY (e.id = pb.selected_edition_id) DESC LIMIT 1) AS "ISBN13",
       w.first_publish_year AS "Year Published", pb.reading_status AS "Status", pr.rating AS "My Rating",
       substr(pb.date_added, 1, 10) AS "Date Added", pb.start_date AS "Date Started", pb.finish_date AS "Date Read",
       pb.current_page AS "Current Page", coalesce(pb.total_pages, w.page_count) AS "Pages", pb.format AS "Format",
       pb.is_favourite AS "Favourite",
       (SELECT group_concat(s.name, ' ; ') FROM shelf_books sb JOIN shelves s ON s.id = sb.shelf_id WHERE sb.personal_book_id = pb.id) AS "Shelves",
       (SELECT count(*) FROM reads r WHERE r.personal_book_id = pb.id AND r.status = 'read') AS "Read Count",
       w.open_library_key AS "Open Library Key"
     FROM personal_books pb JOIN works w ON w.id = pb.work_id LEFT JOIN personal_ratings pr ON pr.personal_book_id = pb.id
     ORDER BY pb.date_added`,
  );
  return toCsv(rows, ["Title", "Author", "ISBN13", "Year Published", "Status", "My Rating", "Date Added", "Date Started", "Date Read",
    "Current Page", "Pages", "Format", "Favourite", "Shelves", "Read Count", "Open Library Key"]);
}

export async function exportReviewsCsv(): Promise<string> {
  const rows = await db().query<Record<string, unknown>>(
    `SELECT w.title AS "Title", r.review_date AS "Date", r.rating_snapshot AS "Rating", r.title AS "Review Title",
       r.review_body AS "Review", r.contains_spoilers AS "Spoilers"
     FROM personal_reviews r JOIN personal_books pb ON pb.id = r.personal_book_id JOIN works w ON w.id = pb.work_id ORDER BY r.review_date`,
  );
  return toCsv(rows, ["Title", "Date", "Rating", "Review Title", "Review", "Spoilers"]);
}

export async function exportDiaryCsv(): Promise<string> {
  const rows = await db().query<Record<string, unknown>>(
    `SELECT w.title AS "Title", r.status AS "Status", r.start_date AS "Started", r.start_date_precision AS "Start Precision",
       r.finish_date AS "Finished", r.finish_date_precision AS "Finish Precision"
     FROM reads r JOIN personal_books pb ON pb.id = r.personal_book_id JOIN works w ON w.id = pb.work_id ORDER BY coalesce(r.finish_date, r.start_date)`,
  );
  return toCsv(rows, ["Title", "Status", "Started", "Start Precision", "Finished", "Finish Precision"]);
}

export async function exportListsCsv(): Promise<string> {
  const rows = await db().query<Record<string, unknown>>(
    `SELECT l.name AS "List", i.position + 1 AS "Position", w.title AS "Title",
       (SELECT group_concat(a.name, ' ; ') FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id) AS "Author",
       i.note AS "Note", w.open_library_key AS "Open Library Key"
     FROM custom_list_items i JOIN custom_lists l ON l.id = i.list_id JOIN works w ON w.id = i.work_id ORDER BY l.name, i.position`,
  );
  return toCsv(rows, ["List", "Position", "Title", "Author", "Note", "Open Library Key"]);
}

/** A CSV row normalised from our own export, Goodreads exports, or a simple title/author list. */
export interface CsvBook {
  row: number;
  title: string;
  author: string;
  isbn: string | null;
  status: ReadingStatus;
  rating: number | null;
  date_read: string | null;
  date_added: string | null;
  shelves: string[];
  review: string | null;
}

const pick = (r: Record<string, string>, ...keys: string[]) => {
  for (const k of keys) {
    const hit = Object.keys(r).find((h) => h.toLowerCase() === k.toLowerCase());
    if (hit && r[hit]) return r[hit];
  }
  return "";
};

const isoDate = (s: string): string | null => {
  const m = s.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
};

export function normaliseCsvRows(rows: Record<string, string>[]): CsvBook[] {
  return rows
    .map((r, i) => {
      const statusRaw = pick(r, "Status", "Exclusive Shelf", "Shelf").toLowerCase();
      const status: ReadingStatus = /currently|reading$|^reading/.test(statusRaw)
        ? "reading"
        : /to-read|want/.test(statusRaw)
          ? "want_to_read"
          : /dnf|did.not|abandon/.test(statusRaw)
            ? "dnf"
            : statusRaw === "" ? (pick(r, "Date Read") ? "read" : "want_to_read") : "read";
      const ratingRaw = Number(pick(r, "My Rating", "Rating"));
      const isbnRaw = pick(r, "ISBN13", "ISBN", "isbn13", "isbn").replace(/[="]/g, "");
      const shelves = pick(r, "Shelves", "Bookshelves")
        .split(/[;,]/)
        .map((s) => s.trim())
        .filter((s) => s && !["read", "to-read", "currently-reading"].includes(s));
      return {
        row: i + 2,
        title: pick(r, "Title", "Book Title", "Name"),
        author: pick(r, "Author", "Authors", "Author l-f").split(" ; ")[0],
        isbn: cleanIsbn(isbnRaw),
        status,
        rating: ratingRaw > 0 && ratingRaw <= 5 ? Math.round(ratingRaw * 2) / 2 : null,
        date_read: isoDate(pick(r, "Date Read", "Finished")),
        date_added: isoDate(pick(r, "Date Added")),
        shelves,
        review: pick(r, "My Review", "Review") || null,
      } satisfies CsvBook;
    })
    .filter((b) => b.title);
}

export type MatchKind = "isbn" | "exact" | "uncertain" | "none";

export interface CsvMatch {
  book: CsvBook;
  kind: MatchKind;
  workId: number | null;
  candidates: WorkCard[];
}

/** Match without guessing: ISBN, then exact normalised title + author. Anything else needs confirmation. */
export async function matchCsv(books: CsvBook[]): Promise<CsvMatch[]> {
  const out: CsvMatch[] = [];
  for (const book of books) {
    if (book.isbn) {
      const w = await one<{ work_id: number }>(`SELECT work_id FROM editions WHERE isbn_13 = ? OR isbn_10 = ? LIMIT 1`, [book.isbn, book.isbn]);
      if (w) {
        out.push({ book, kind: "isbn", workId: w.work_id, candidates: [] });
        continue;
      }
    }
    const exact = await exactTitleAuthor(book.title, book.author);
    if (exact) {
      out.push({ book, kind: "exact", workId: exact, candidates: [] });
      continue;
    }
    // Candidates only (user confirms): progressively looser queries. Goodreads titles often carry
    // subtitles or series suffixes, e.g. "Dune (Dune Chronicles, #1)" or "The Guide: A Novel".
    const base = book.title.replace(/\s*[(:[].*$/, "").trim() || book.title;
    const surname = book.author.split(/\s+/).at(-1) ?? "";
    let candidates: WorkCard[] = [];
    for (const q of [`${book.title} ${book.author}`, `${base} ${surname}`, base]) {
      candidates = (await searchWorks(q.trim(), { limit: 3, correct: false })).works;
      if (candidates.length) break;
    }
    out.push({ book, kind: candidates.length ? "uncertain" : "none", workId: null, candidates });
  }
  return out;
}

/** Apply confirmed matches. `workId: null` with createManual creates a manual catalogue entry. */
export async function applyCsvImport(
  decisions: { book: CsvBook; workId: number | null; createManual: boolean }[],
): Promise<ImportSummary> {
  const summary: ImportSummary = { added: 0, skipped_existing: 0, created_manual: 0, lists: 0 };
  for (const { book, workId: chosen, createManual } of decisions) {
    let workId = chosen;
    if (!workId && createManual) {
      workId = await createManualWork({ title: book.title, author: book.author || "Unknown", isbn: book.isbn });
      summary.created_manual++;
    }
    if (!workId) continue;
    if (await getPersonalBook(workId)) {
      summary.skipped_existing++;
      continue;
    }
    const pbId = await addToLibrary(workId, book.status, {
      date: book.status === "read" ? book.date_read : book.date_added,
      precision: book.status === "read" && !book.date_read ? "unknown" : "day",
    });
    if (book.date_added) await db().execute(`UPDATE personal_books SET date_added = ? WHERE id = ?`, [book.date_added, pbId]);
    if (book.rating) await setRating(pbId, book.rating);
    if (book.review) {
      await db().execute(`INSERT INTO personal_reviews(personal_book_id, review_body, review_date, rating_snapshot) VALUES (?, ?, ?, ?)`, [
        pbId, book.review, book.date_read ?? new Date().toISOString().slice(0, 10), book.rating,
      ]);
    }
    for (const name of book.shelves) {
      await db().execute(`INSERT OR IGNORE INTO shelves(name) VALUES (?)`, [name]);
      await db().execute(`INSERT OR IGNORE INTO shelf_books(shelf_id, personal_book_id) SELECT id, ? FROM shelves WHERE name = ?`, [pbId, name]);
    }
    summary.added++;
  }
  return summary;
}
