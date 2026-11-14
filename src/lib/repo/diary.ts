import { db } from "../db";
import type { DatePrecision } from "../types";

export interface DiaryEntry {
  kind: "finished" | "started" | "dnf" | "session";
  date: string | null; // ISO day/month/year depending on precision
  precision: DatePrecision;
  work_id: number;
  title: string;
  authors: string | null;
  primary_cover_id: number | null;
  rating: number | null;
  pages: number | null;
  minutes: number | null;
  notes: string | null;
  read_id: number | null;
  has_review: number;
  liked: number;
  reread: number;
}

const BASE = `w.id AS work_id, w.title, w.primary_cover_id, pr.rating, pb.is_favourite AS liked,
  (SELECT group_concat(a.name, ' ; ') FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id) AS authors,
  (SELECT count(*) FROM personal_reviews rv WHERE rv.personal_book_id = pb.id) AS has_review`;
const JOIN = `JOIN personal_books pb ON pb.id = x.personal_book_id JOIN works w ON w.id = pb.work_id
  LEFT JOIN personal_ratings pr ON pr.personal_book_id = pb.id`;

/** Chronological diary: finishes, starts, DNFs and sessions, newest first. */
export async function diary(opts: { year?: number | null; includeSessions?: boolean } = {}): Promise<DiaryEntry[]> {
  const yearFilter = (col: string) => (opts.year ? ` AND substr(${col}, 1, 4) = '${Number(opts.year)}'` : "");
  const parts = [
    `SELECT CASE x.status WHEN 'dnf' THEN 'dnf' ELSE 'finished' END AS kind, x.finish_date AS date,
            x.finish_date_precision AS precision, ${BASE}, NULL AS pages, NULL AS minutes, NULL AS notes, x.id AS read_id,
            (SELECT count(*) FROM reads r2 WHERE r2.personal_book_id = x.personal_book_id AND r2.status = 'read' AND r2.id < x.id) AS reread
     FROM reads x ${JOIN} WHERE x.status IN ('read', 'dnf')${yearFilter("x.finish_date")}`,
    `SELECT 'started' AS kind, x.start_date AS date, x.start_date_precision AS precision, ${BASE},
            NULL, NULL, NULL, x.id, 0 FROM reads x ${JOIN}
     WHERE x.start_date IS NOT NULL AND x.start_date_precision != 'unknown'${yearFilter("x.start_date")}`,
  ];
  if (opts.includeSessions !== false) {
    parts.push(
      `SELECT 'session' AS kind, x.session_date AS date, 'day' AS precision, ${BASE},
              x.pages_read, x.duration_minutes, x.notes, NULL, 0 FROM reading_sessions x ${JOIN}
       WHERE 1${yearFilter("x.session_date")}`,
    );
  }
  return db().query<DiaryEntry>(
    `SELECT * FROM (${parts.join(" UNION ALL ")})
     ORDER BY date IS NULL, date DESC, CASE kind WHEN 'finished' THEN 0 WHEN 'dnf' THEN 1 WHEN 'session' THEN 2 ELSE 3 END`,
  );
}

export async function diaryYears(): Promise<number[]> {
  const rows = await db().query<{ y: string }>(
    `SELECT DISTINCT substr(d, 1, 4) AS y FROM (
       SELECT finish_date AS d FROM reads UNION SELECT start_date FROM reads UNION SELECT session_date FROM reading_sessions)
     WHERE d IS NOT NULL ORDER BY y DESC`,
  );
  return rows.map((r) => Number(r.y)).filter(Boolean);
}

export interface CalendarDay {
  date: string;
  finished: { work_id: number; title: string; primary_cover_id: number | null }[];
  sessions: number;
  pages: number;
}

/** Month grid data: day-precision finishes and session activity. */
export async function calendarMonth(year: number, month: number): Promise<Map<string, CalendarDay>> {
  const prefix = `${year}-${String(month).padStart(2, "0")}`;
  const [fin, ses] = await Promise.all([
    db().query<{ date: string; work_id: number; title: string; primary_cover_id: number | null }>(
      `SELECT r.finish_date AS date, w.id AS work_id, w.title, w.primary_cover_id
       FROM reads r JOIN personal_books pb ON pb.id = r.personal_book_id JOIN works w ON w.id = pb.work_id
       WHERE r.status = 'read' AND r.finish_date_precision = 'day' AND substr(r.finish_date, 1, 7) = ?`,
      [prefix],
    ),
    db().query<{ date: string; n: number; pages: number }>(
      `SELECT session_date AS date, count(*) AS n, coalesce(sum(pages_read), 0) AS pages FROM reading_sessions
       WHERE substr(session_date, 1, 7) = ? GROUP BY session_date`,
      [prefix],
    ),
  ]);
  const out = new Map<string, CalendarDay>();
  const get = (d: string) => {
    let v = out.get(d);
    if (!v) out.set(d, (v = { date: d, finished: [], sessions: 0, pages: 0 }));
    return v;
  };
  for (const f of fin) get(f.date.slice(0, 10)).finished.push(f);
  for (const s of ses) {
    const v = get(s.date.slice(0, 10));
    v.sessions = s.n;
    v.pages = s.pages;
  }
  return out;
}

export interface ActivityDay {
  date: string;
  pages: number;
  sessions: number;
  finished: number;
}

/** Per-day reading activity (sessions and day-precise finishes) since `from` (inclusive). */
export async function activitySince(from: string): Promise<ActivityDay[]> {
  return db().query<ActivityDay>(
    `SELECT d AS date, sum(pages) AS pages, sum(sessions) AS sessions, sum(finished) AS finished FROM (
       SELECT substr(session_date, 1, 10) AS d, coalesce(pages_read, 0) AS pages, 1 AS sessions, 0 AS finished
       FROM reading_sessions WHERE session_date >= ?
       UNION ALL
       SELECT substr(finish_date, 1, 10), 0, 0, 1 FROM reads
       WHERE status = 'read' AND finish_date_precision = 'day' AND finish_date >= ?)
     GROUP BY d ORDER BY d`,
    [from, from],
  );
}
