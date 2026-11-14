import { db, one } from "../db";

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const row = await one<{ value: string }>(`SELECT value FROM app_settings WHERE key = ?`, [key]);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await db().execute(
    `INSERT INTO app_settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, JSON.stringify(value)],
  );
}

export interface Goal {
  year: number;
  target_books: number | null;
  target_pages: number | null;
}

export async function getGoal(year: number): Promise<Goal | undefined> {
  return one<Goal>(`SELECT * FROM reading_goals WHERE year = ?`, [year]);
}

export async function setGoal(year: number, books: number | null, pages: number | null): Promise<void> {
  await db().execute(
    `INSERT INTO reading_goals(year, target_books, target_pages) VALUES (?, ?, ?)
     ON CONFLICT(year) DO UPDATE SET target_books = excluded.target_books, target_pages = excluded.target_pages`,
    [year, books, pages],
  );
}

export type DashboardSection =
  | "reading"
  | "goal"
  | "finished"
  | "added"
  | "reviews"
  | "authors"
  | "genres"
  | "snapshot"
  | "upnext";

export const DASHBOARD_LABEL: Record<DashboardSection, string> = {
  reading: "Currently reading",
  goal: "Reading goal",
  snapshot: "Reading activity",
  upnext: "Up next",
  finished: "Recently finished",
  added: "Recently added",
  reviews: "Recent reviews",
  authors: "Favourite authors",
  genres: "Favourite genres",
};

export const DEFAULT_DASHBOARD: { id: DashboardSection; visible: boolean }[] = [
  { id: "reading", visible: true },
  { id: "goal", visible: true },
  { id: "snapshot", visible: true },
  { id: "finished", visible: true },
  { id: "upnext", visible: true },
  { id: "reviews", visible: true },
  { id: "added", visible: true },
  { id: "authors", visible: true },
  { id: "genres", visible: true },
];

/** Stored layouts from older versions gain any sections added since. */
export function withAllSections(layout: { id: DashboardSection; visible: boolean }[]) {
  const known = new Set(layout.map((l) => l.id));
  return [...layout.filter((l) => l.id in DASHBOARD_LABEL), ...DEFAULT_DASHBOARD.filter((d) => !known.has(d.id))];
}
