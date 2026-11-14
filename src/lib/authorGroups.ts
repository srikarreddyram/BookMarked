import { STATUS_LABEL, type WorkCard } from "./types";

export type AuthorWork = WorkCard & {
  series_id: number | null;
  series_name: string | null;
  series_order: number | null;
};

export type AuthorGroupBy = "era" | "series" | "status" | "rating" | "none";
export type AuthorSort = "oldest" | "newest" | "popular" | "title" | "rating";

export interface WorkGroup {
  key: string;
  title: string;
  /** Secondary line under the heading, e.g. "1992 – 1997 · Early work". */
  note?: string;
  seriesId?: number;
  read?: number;
  works: AuthorWork[];
  /** Per-work badge shown on the tile (series position or year). */
  badge: (w: AuthorWork) => string | null;
}

const year = (w: AuthorWork) => w.first_publish_year ?? null;

export function sortWorks(works: AuthorWork[], sort: AuthorSort): AuthorWork[] {
  const by: Record<AuthorSort, (a: AuthorWork, b: AuthorWork) => number> = {
    oldest: (a, b) => (year(a) ?? 9999) - (year(b) ?? 9999) || a.title.localeCompare(b.title),
    newest: (a, b) => (year(b) ?? -1) - (year(a) ?? -1) || a.title.localeCompare(b.title),
    popular: (a, b) => b.popularity - a.popularity,
    title: (a, b) => a.title.localeCompare(b.title),
    rating: (a, b) => (b.rating ?? -1) - (a.rating ?? -1) || b.popularity - a.popularity,
  };
  return [...works].sort(by[sort]);
}

/**
 * Career phases come from the author's own dated works: the span between the
 * first and last publication is split in thirds. Short careers (< 15 years)
 * get decades only. Works dated after the author's death are "Posthumous".
 */
export function eraOf(decade: number, first: number, last: number): string | null {
  const span = last - first;
  if (span < 15) return null;
  const mid = Math.min(Math.max(decade + 5, first), last);
  const pos = (mid - first) / span;
  return pos < 1 / 3 ? "Early work" : pos < 2 / 3 ? "Middle period" : "Late work";
}

export function groupAuthorWorks(
  works: AuthorWork[],
  groupBy: AuthorGroupBy,
  sort: AuthorSort,
  opts: { deathYear?: number | null } = {},
): WorkGroup[] {
  const sorted = sortWorks(works, sort);
  const yearBadge = (w: AuthorWork) => (w.first_publish_year ? String(w.first_publish_year) : null);

  if (groupBy === "none") return [{ key: "all", title: "All works", works: sorted, badge: yearBadge }];

  if (groupBy === "era") {
    const dated = works.map(year).filter((y): y is number => y != null);
    const first = Math.min(...dated);
    const last = Math.max(...dated);
    const buckets = new Map<string, AuthorWork[]>();
    for (const w of sorted) {
      const y = year(w);
      const k = y == null ? "undated" : opts.deathYear && y > opts.deathYear ? "posthumous" : String(Math.floor(y / 10) * 10);
      (buckets.get(k) ?? buckets.set(k, []).get(k)!).push(w);
    }
    const keys = [...buckets.keys()].filter((k) => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b));
    if (sort === "newest") keys.reverse();
    const groups: WorkGroup[] = keys.map((k) => {
      const list = buckets.get(k)!;
      const ys = list.map(year).filter((y): y is number => y != null);
      const lo = Math.min(...ys);
      const hi = Math.max(...ys);
      const era = eraOf(Number(k), first, last);
      return {
        key: k,
        title: `${k}s`,
        note: [lo === hi ? String(lo) : `${lo} – ${hi}`, era].filter(Boolean).join(" · "),
        works: list,
        badge: yearBadge,
      };
    });
    if (buckets.has("posthumous")) groups.push({ key: "posthumous", title: "Posthumous", note: `published after ${opts.deathYear}`, works: buckets.get("posthumous")!, badge: yearBadge });
    if (buckets.has("undated")) groups.push({ key: "undated", title: "Undated", works: buckets.get("undated")!, badge: () => null });
    return groups;
  }

  if (groupBy === "series") {
    const series = new Map<number, AuthorWork[]>();
    const standalone: AuthorWork[] = [];
    for (const w of sorted) {
      if (w.series_id != null) (series.get(w.series_id) ?? series.set(w.series_id, []).get(w.series_id)!).push(w);
      else standalone.push(w);
    }
    const groups: WorkGroup[] = [...series.entries()].map(([id, list]) => {
      // Inside a series, reading order always wins; publication year breaks ties.
      list.sort((a, b) => (a.series_order ?? 999) - (b.series_order ?? 999) || (year(a) ?? 9999) - (year(b) ?? 9999));
      const ys = list.map(year).filter((y): y is number => y != null);
      const read = list.filter((w) => w.reading_status === "read").length;
      return {
        key: `s${id}`,
        title: list[0].series_name ?? "Series",
        note: [ys.length ? (Math.min(...ys) === Math.max(...ys) ? String(ys[0]) : `${Math.min(...ys)} – ${Math.max(...ys)}`) : null, `${read} of ${list.length} read`]
          .filter(Boolean)
          .join(" · "),
        seriesId: id,
        read,
        works: list,
        badge: (w) => (w.series_order != null ? `Book ${Number.isInteger(w.series_order) ? w.series_order : w.series_order.toFixed(1)}` : yearBadge(w)),
      };
    });
    // Series in order of when they began (newest first if asked).
    const start = (g: WorkGroup) => Math.min(...g.works.map((w) => year(w) ?? 9999));
    groups.sort((a, b) => (sort === "newest" ? start(b) - start(a) : start(a) - start(b)));
    if (standalone.length) groups.push({ key: "standalone", title: groups.length ? "Standalone works" : "All works", note: groups.length ? undefined : "No series recorded for this author", works: standalone, badge: yearBadge });
    return groups;
  }

  if (groupBy === "status") {
    const order = ["reading", "read", "want_to_read", "dnf", null] as const;
    return order
      .map((s) => ({
        key: s ?? "none",
        title: s ? STATUS_LABEL[s] : "Not in your library",
        works: sorted.filter((w) => (w.reading_status ?? null) === s),
        badge: yearBadge,
      }))
      .filter((g) => g.works.length);
  }

  // rating
  const ratings = [...new Set(works.map((w) => w.rating).filter((r): r is number => r != null))].sort((a, b) => b - a);
  const groups: WorkGroup[] = ratings.map((r) => ({ key: `r${r}`, title: `${r.toFixed(1)} stars`, works: sorted.filter((w) => w.rating === r), badge: yearBadge }));
  const unrated = sorted.filter((w) => w.rating == null);
  if (unrated.length) groups.push({ key: "unrated", title: "Not rated", works: unrated, badge: yearBadge });
  return groups;
}
