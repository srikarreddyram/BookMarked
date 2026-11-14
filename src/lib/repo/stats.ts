import { db, one } from "../db";

/**
 * Statistics are computed only from recorded data (PRD FR-9.4):
 *  - a "book read" is a completed read (status = 'read'); re-reads count again
 *  - a read counts toward a year only if its finish date has at least year precision
 *  - monthly charts use month/day precision only; the remainder is reported, not guessed
 *  - page totals use the user's page count, then the work's; unknown pages are excluded and counted
 */

const PAGES = `coalesce(pb.total_pages, w.page_count)`;
const READS = `FROM reads r JOIN personal_books pb ON pb.id = r.personal_book_id JOIN works w ON w.id = pb.work_id`;

export interface GeneralStats {
  books_read: number;
  pages_read: number;
  reads_missing_pages: number;
  currently_reading: number;
  want_to_read: number;
  dnf: number;
  avg_rating: number | null;
  rated: number;
  authors_read: number;
  series_completed: number;
  reviews: number;
}

export async function generalStats(): Promise<GeneralStats> {
  const g = (await one<GeneralStats>(
    `SELECT
       (SELECT count(*) ${READS} WHERE r.status = 'read') AS books_read,
       (SELECT coalesce(sum(${PAGES}), 0) ${READS} WHERE r.status = 'read') AS pages_read,
       (SELECT count(*) ${READS} WHERE r.status = 'read' AND ${PAGES} IS NULL) AS reads_missing_pages,
       (SELECT count(*) FROM personal_books WHERE reading_status = 'reading') AS currently_reading,
       (SELECT count(*) FROM personal_books WHERE reading_status = 'want_to_read') AS want_to_read,
       (SELECT count(*) FROM personal_books WHERE reading_status = 'dnf') AS dnf,
       (SELECT round(avg(rating), 2) FROM personal_ratings) AS avg_rating,
       (SELECT count(*) FROM personal_ratings) AS rated,
       (SELECT count(DISTINCT wa.author_id) FROM personal_books pb JOIN work_authors wa ON wa.work_id = pb.work_id
          WHERE pb.reading_status = 'read' OR EXISTS (SELECT 1 FROM reads r WHERE r.personal_book_id = pb.id AND r.status = 'read')) AS authors_read,
       (SELECT count(*) FROM (SELECT ws.series_id FROM work_series ws LEFT JOIN personal_books pb ON pb.work_id = ws.work_id
          GROUP BY ws.series_id HAVING count(*) >= 2 AND sum(CASE WHEN EXISTS (SELECT 1 FROM reads r WHERE r.personal_book_id = pb.id AND r.status = 'read') THEN 1 ELSE 0 END) = count(*))) AS series_completed,
       (SELECT count(*) FROM personal_reviews) AS reviews`,
  ))!;
  return g;
}

export interface YearStats {
  year: number;
  books: number;
  pages: number;
  missing_pages: number;
  without_month: number;
  months: { month: number; books: number; pages: number }[];
  avg_per_month: number;
  avg_rating: number | null;
  top_authors: { id: number; name: string; n: number }[];
  top_genres: { id: number; name: string; n: number }[];
  highest_rated: { work_id: number; title: string; rating: number; primary_cover_id: number | null; authors: string | null }[];
}

export async function yearStats(year: number): Promise<YearStats> {
  const y = String(year);
  const d = db();
  const [totals, months, authors, genres, best, rating] = await Promise.all([
    one<{ books: number; pages: number; missing_pages: number; without_month: number }>(
      `SELECT count(*) AS books, coalesce(sum(${PAGES}), 0) AS pages, sum(${PAGES} IS NULL) AS missing_pages,
              sum(r.finish_date_precision = 'year') AS without_month
       ${READS} WHERE r.status = 'read' AND substr(r.finish_date, 1, 4) = ?`,
      [y],
    ),
    d.query<{ month: number; books: number; pages: number }>(
      `SELECT CAST(substr(r.finish_date, 6, 2) AS INTEGER) AS month, count(*) AS books, coalesce(sum(${PAGES}), 0) AS pages
       ${READS} WHERE r.status = 'read' AND substr(r.finish_date, 1, 4) = ? AND r.finish_date_precision IN ('day', 'month')
       GROUP BY month ORDER BY month`,
      [y],
    ),
    d.query<{ id: number; name: string; n: number }>(
      `SELECT a.id, a.name, count(*) AS n ${READS} JOIN work_authors wa ON wa.work_id = w.id JOIN authors a ON a.id = wa.author_id
       WHERE r.status = 'read' AND substr(r.finish_date, 1, 4) = ? GROUP BY a.id ORDER BY n DESC, a.name LIMIT 8`,
      [y],
    ),
    topGenres(`r.status = 'read' AND substr(r.finish_date, 1, 4) = ?`, [y], 8),
    d.query<YearStats["highest_rated"][number]>(
      `SELECT DISTINCT w.id AS work_id, w.title, pr.rating, w.primary_cover_id,
         (SELECT group_concat(a.name, ' ; ') FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id) AS authors
       ${READS} JOIN personal_ratings pr ON pr.personal_book_id = pb.id
       WHERE r.status = 'read' AND substr(r.finish_date, 1, 4) = ?
       ORDER BY pr.rating DESC, pb.is_favourite DESC, r.finish_date DESC LIMIT 10`,
      [y],
    ),
    one<{ avg: number | null }>(
      `SELECT round(avg(pr.rating), 2) AS avg FROM (SELECT DISTINCT r.personal_book_id ${READS}
         WHERE r.status = 'read' AND substr(r.finish_date, 1, 4) = ?) x
       JOIN personal_ratings pr ON pr.personal_book_id = x.personal_book_id`,
      [y],
    ),
  ]);
  const full = Array.from({ length: 12 }, (_, i) => months.find((m) => m.month === i + 1) ?? { month: i + 1, books: 0, pages: 0 });
  const now = new Date();
  const monthsElapsed = year < now.getFullYear() ? 12 : year === now.getFullYear() ? now.getMonth() + 1 : 0;
  const t = totals ?? { books: 0, pages: 0, missing_pages: 0, without_month: 0 };
  return {
    year,
    books: t.books ?? 0,
    pages: t.pages ?? 0,
    missing_pages: t.missing_pages ?? 0,
    without_month: t.without_month ?? 0,
    months: full,
    avg_per_month: monthsElapsed ? Math.round(((t.books ?? 0) / monthsElapsed) * 10) / 10 : 0,
    avg_rating: rating?.avg ?? null,
    top_authors: authors,
    top_genres: genres,
    highest_rated: best,
  };
}

/** Genres are subject headings; very generic headings are excluded so the list says something. */
const GENERIC_SUBJECTS = [
  "fiction", "fiction general", "novel", "novels", "literature", "english literature", "american literature", "general",
  "juvenile fiction", "large type books", "accessible book", "protected daisy", "in library", "english fiction",
  "american fiction", "fiction in english", "nyt bestseller", "long now manual for civilization",
];

export async function topGenres(where: string, params: (string | number)[], limit: number) {
  return db().query<{ id: number; name: string; n: number }>(
    `SELECT s.id, s.name, count(DISTINCT w.id) AS n ${READS}
     JOIN work_subjects ws ON ws.work_id = w.id JOIN subjects s ON s.id = ws.subject_id
     WHERE ${where} AND s.kind = 'subject' AND s.normalized NOT IN (${GENERIC_SUBJECTS.map(() => "?").join(",")})
       AND s.normalized NOT LIKE '%fiction general%' AND s.normalized NOT LIKE 'nyt %'
     GROUP BY s.id ORDER BY n DESC, s.name LIMIT ?`,
    [...params, ...GENERIC_SUBJECTS, limit],
  );
}

export async function readingYears(): Promise<number[]> {
  const rows = await db().query<{ y: string }>(
    `SELECT DISTINCT substr(finish_date, 1, 4) AS y FROM reads WHERE status = 'read' AND finish_date IS NOT NULL ORDER BY y DESC`,
  );
  return rows.map((r) => Number(r.y)).filter(Boolean);
}

export async function booksPerYear(): Promise<{ year: number; books: number; pages: number }[]> {
  return db().query(
    `SELECT CAST(substr(r.finish_date, 1, 4) AS INTEGER) AS year, count(*) AS books, coalesce(sum(${PAGES}), 0) AS pages
     ${READS} WHERE r.status = 'read' AND r.finish_date IS NOT NULL GROUP BY year ORDER BY year`,
  );
}

export interface Distributions {
  decades: { decade: number; n: number }[];
  ratings: { rating: number; n: number }[];
  authors: { id: number; name: string; n: number }[];
  genres: { id: number; name: string; n: number }[];
  longest: { work_id: number; title: string; pages: number }[];
  shortest: { work_id: number; title: string; pages: number }[];
  avg_completion_days: number | null;
  completion_sample: number;
  fastest: { work_id: number; title: string; days: number } | null;
  streak: { current: number; longest: number; longest_end: string | null };
}

export async function distributions(year?: number | null): Promise<Distributions> {
  const yw = year ? ` AND substr(r.finish_date, 1, 4) = '${Number(year)}'` : "";
  const d = db();
  const [decades, ratings, authors, genres, longest, shortest, completion, fastest, days] = await Promise.all([
    d.query<{ decade: number; n: number }>(
      `SELECT (w.first_publish_year / 10) * 10 AS decade, count(DISTINCT w.id) AS n ${READS}
       WHERE r.status = 'read' AND w.first_publish_year IS NOT NULL${yw} GROUP BY decade ORDER BY decade`,
    ),
    d.query<{ rating: number; n: number }>(
      year
        ? `SELECT pr.rating, count(DISTINCT pb.id) AS n ${READS} JOIN personal_ratings pr ON pr.personal_book_id = pb.id
           WHERE r.status = 'read'${yw} GROUP BY pr.rating ORDER BY pr.rating`
        : `SELECT rating, count(*) AS n FROM personal_ratings GROUP BY rating ORDER BY rating`,
    ),
    d.query<{ id: number; name: string; n: number }>(
      `SELECT a.id, a.name, count(*) AS n ${READS} JOIN work_authors wa ON wa.work_id = w.id JOIN authors a ON a.id = wa.author_id
       WHERE r.status = 'read'${yw} GROUP BY a.id ORDER BY n DESC, a.name LIMIT 10`,
    ),
    topGenres(`r.status = 'read'${yw}`, [], 10),
    d.query<{ work_id: number; title: string; pages: number }>(
      `SELECT DISTINCT w.id AS work_id, w.title, ${PAGES} AS pages ${READS} WHERE r.status = 'read' AND ${PAGES} IS NOT NULL${yw}
       ORDER BY pages DESC LIMIT 3`,
    ),
    d.query<{ work_id: number; title: string; pages: number }>(
      `SELECT DISTINCT w.id AS work_id, w.title, ${PAGES} AS pages ${READS} WHERE r.status = 'read' AND ${PAGES} IS NOT NULL${yw}
       ORDER BY pages ASC LIMIT 3`,
    ),
    one<{ avg: number | null; n: number }>(
      `SELECT round(avg(julianday(r.finish_date) - julianday(r.start_date) + 1), 1) AS avg, count(*) AS n ${READS}
       WHERE r.status = 'read' AND r.start_date_precision = 'day' AND r.finish_date_precision = 'day'
         AND r.finish_date >= r.start_date${yw}`,
    ),
    one<{ work_id: number; title: string; days: number }>(
      `SELECT w.id AS work_id, w.title, CAST(julianday(r.finish_date) - julianday(r.start_date) + 1 AS INTEGER) AS days ${READS}
       WHERE r.status = 'read' AND r.start_date_precision = 'day' AND r.finish_date_precision = 'day'
         AND r.finish_date >= r.start_date${yw} ORDER BY days ASC, ${PAGES} DESC LIMIT 1`,
    ),
    d.query<{ d: string }>(
      `SELECT DISTINCT d FROM (
         SELECT session_date AS d FROM reading_sessions
         UNION SELECT finish_date FROM reads WHERE finish_date_precision = 'day' AND status = 'read')
       WHERE d IS NOT NULL ORDER BY d`,
    ),
  ]);
  return {
    decades,
    ratings,
    authors,
    genres,
    longest,
    shortest,
    avg_completion_days: completion?.avg ?? null,
    completion_sample: completion?.n ?? 0,
    fastest: fastest ?? null,
    streak: streaks(days.map((x) => x.d.slice(0, 10))),
  };
}

/** Consecutive-day streaks over sorted, distinct ISO dates. */
export function streaks(sortedDays: string[], todayIso = new Date().toISOString().slice(0, 10)) {
  let longest = 0;
  let longestEnd: string | null = null;
  let run = 0;
  let prev: number | null = null;
  const dayNum = (s: string) => Math.round(Date.parse(s + "T00:00:00Z") / 86400000);
  for (const s of sortedDays) {
    const n = dayNum(s);
    run = prev !== null && n === prev + 1 ? run + 1 : prev === n ? run : 1;
    prev = n;
    if (run > longest) {
      longest = run;
      longestEnd = s;
    }
  }
  const t = dayNum(todayIso);
  const current = prev !== null && (prev === t || prev === t - 1) ? run : 0;
  return { current, longest, longest_end: longestEnd };
}

export interface Wrapped {
  year: number;
  stats: YearStats;
  favourite: { work_id: number; title: string; rating: number | null; primary_cover_id: number | null; authors: string | null } | null;
  most_read_author: { id: number; name: string; n: number } | null;
  highest_rated_author: { id: number; name: string; avg: number; n: number } | null;
  first_book: { work_id: number; title: string; date: string; primary_cover_id: number | null } | null;
  last_book: { work_id: number; title: string; date: string; primary_cover_id: number | null } | null;
  longest: { work_id: number; title: string; pages: number } | null;
  fastest: { work_id: number; title: string; days: number } | null;
  covers: { work_id: number; primary_cover_id: number }[];
  dist: Distributions;
}

export async function wrapped(year: number): Promise<Wrapped> {
  const y = String(year);
  const [stats, dist, fav, hra, first, last, covers] = await Promise.all([
    yearStats(year),
    distributions(year),
    one<Wrapped["favourite"]>(
      `SELECT w.id AS work_id, w.title, pr.rating, w.primary_cover_id,
         (SELECT group_concat(a.name, ' ; ') FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id) AS authors
       ${READS} LEFT JOIN personal_ratings pr ON pr.personal_book_id = pb.id
       WHERE r.status = 'read' AND substr(r.finish_date, 1, 4) = ? AND (pr.rating IS NOT NULL OR pb.is_favourite = 1)
       ORDER BY coalesce(pr.rating, 0) DESC, pb.is_favourite DESC, r.finish_date DESC LIMIT 1`,
      [y],
    ),
    one<NonNullable<Wrapped["highest_rated_author"]>>(
      `SELECT a.id, a.name, round(avg(pr.rating), 2) AS avg, count(*) AS n ${READS}
       JOIN personal_ratings pr ON pr.personal_book_id = pb.id
       JOIN work_authors wa ON wa.work_id = w.id AND wa.position = 0 JOIN authors a ON a.id = wa.author_id
       WHERE r.status = 'read' AND substr(r.finish_date, 1, 4) = ? GROUP BY a.id HAVING n >= 2 ORDER BY avg DESC, n DESC LIMIT 1`,
      [y],
    ),
    one<NonNullable<Wrapped["first_book"]>>(
      `SELECT w.id AS work_id, w.title, r.finish_date AS date, w.primary_cover_id ${READS}
       WHERE r.status = 'read' AND substr(r.finish_date, 1, 4) = ? AND r.finish_date_precision = 'day' ORDER BY r.finish_date ASC LIMIT 1`,
      [y],
    ),
    one<NonNullable<Wrapped["last_book"]>>(
      `SELECT w.id AS work_id, w.title, r.finish_date AS date, w.primary_cover_id ${READS}
       WHERE r.status = 'read' AND substr(r.finish_date, 1, 4) = ? AND r.finish_date_precision = 'day' ORDER BY r.finish_date DESC LIMIT 1`,
      [y],
    ),
    db().query<{ work_id: number; primary_cover_id: number }>(
      `SELECT DISTINCT w.id AS work_id, w.primary_cover_id ${READS}
       WHERE r.status = 'read' AND substr(r.finish_date, 1, 4) = ? AND w.primary_cover_id IS NOT NULL ORDER BY r.finish_date LIMIT 60`,
      [y],
    ),
  ]);
  return {
    year,
    stats,
    favourite: fav ?? null,
    most_read_author: stats.top_authors[0] ?? null,
    highest_rated_author: hra ?? null,
    first_book: first ?? null,
    last_book: last ?? null,
    longest: dist.longest[0] ?? null,
    fastest: dist.fastest,
    covers,
    dist,
  };
}

/** Dashboard: favourite authors/genres across all reads, weighted by rating. */
export async function favouriteAuthors(limit = 6) {
  return db().query<{ id: number; name: string; n: number; avg: number | null; portrait_url: string | null; photo_cover_id: number | null }>(
    `SELECT a.id, a.name, a.portrait_url, a.photo_cover_id, count(DISTINCT pb.id) AS n, round(avg(pr.rating), 1) AS avg
     FROM personal_books pb JOIN work_authors wa ON wa.work_id = pb.work_id AND wa.position = 0 JOIN authors a ON a.id = wa.author_id
     LEFT JOIN personal_ratings pr ON pr.personal_book_id = pb.id
     WHERE pb.reading_status IN ('read', 'reading')
     GROUP BY a.id ORDER BY count(DISTINCT pb.id) * coalesce(avg(pr.rating), 3) DESC LIMIT ?`,
    [limit],
  );
}

export async function favouriteGenres(limit = 8) {
  return topGenres(`r.status = 'read'`, [], limit);
}
