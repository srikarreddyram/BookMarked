import { describe, expect, it } from "vitest";
import { eraOf, groupAuthorWorks, type AuthorWork } from "../src/lib/authorGroups";
import { authorWorks } from "../src/lib/repo/catalogue";
import { addToLibrary } from "../src/lib/repo/library";
import { setupDb } from "./helpers";

let nextId = 1;
const w = (title: string, year: number | null, extra: Partial<AuthorWork> = {}): AuthorWork => ({
  id: nextId++, title, subtitle: null, first_publish_year: year, primary_cover_id: null, authors: "A", author_ids: "1",
  page_count: null, popularity: 0, ol_rating: null, ol_count: null, personal_book_id: null, reading_status: null, rating: null,
  is_favourite: null, series_id: null, series_name: null, series_order: null, ...extra,
});

describe("author grouping", () => {
  const works = [
    w("First Novel", 1950),
    w("Stories", 1958),
    w("Big Middle Book", 1971, { popularity: 900 }),
    w("Saga I", 1965, { series_id: 1, series_name: "Saga", series_order: 1, reading_status: "read" }),
    w("Saga II", 1968, { series_id: 1, series_name: "Saga", series_order: 2 }),
    w("Saga 0", 1990, { series_id: 1, series_name: "Saga", series_order: 0.5 }),
    w("Late Essays", 1994),
    w("Found Manuscript", 2005),
    w("Undated Letters", null),
  ];

  it("eras: decades labelled by career phase, posthumous and undated last", () => {
    const g = groupAuthorWorks(works, "era", "oldest", { deathYear: 1998 });
    expect(g.map((x) => x.title)).toEqual(["1950s", "1960s", "1970s", "1990s", "Posthumous", "Undated"]);
    expect(g[0].note).toBe("1950 – 1958 · Early work");
    expect(g[2].note).toBe("1971 · Middle period");
    expect(g[3].note).toContain("Late work");
    expect(g[4].works.map((x) => x.title)).toEqual(["Found Manuscript"]);
  });

  it("eras: newest-first reverses the eras", () => {
    expect(groupAuthorWorks(works, "era", "newest").map((x) => x.title).slice(0, 2)).toEqual(["2000s", "1990s"]);
  });

  it("short careers get decades without phase labels", () => {
    expect(eraOf(1990, 1991, 1999)).toBeNull();
  });

  it("series: reading order inside, progress counted, standalone last", () => {
    const g = groupAuthorWorks(works, "series", "popular");
    expect(g[0]).toMatchObject({ title: "Saga", seriesId: 1, read: 1 });
    expect(g[0].works.map((x) => x.title)).toEqual(["Saga 0", "Saga I", "Saga II"]);
    expect(g[0].badge(g[0].works[0])).toBe("Book 0.5");
    expect(g[0].note).toBe("1965 – 1990 · 1 of 3 read");
    expect(g.at(-1)!.title).toBe("Standalone works");
    expect(g.at(-1)!.works[0].title).toBe("Big Middle Book"); // most read first
  });

  it("none: one group in the chosen order", () => {
    const g = groupAuthorWorks(works, "none", "title");
    expect(g).toHaveLength(1);
    expect(g[0].works[0].title).toBe("Big Middle Book");
  });
});

describe("authorWorks query", () => {
  it("returns series id, name and order for linking", async () => {
    setupDb();
    await addToLibrary(1, "read");
    const rows = await authorWorks(1);
    expect(rows.map((r) => [r.title, r.series_name, r.series_order])).toEqual([
      ["Dune", "Dune", 1], ["Dune Messiah", "Dune", 2], ["Children of Dune", "Dune", 3],
    ]);
    const g = groupAuthorWorks(rows, "series", "oldest");
    expect(g[0]).toMatchObject({ title: "Dune", read: 1 });
  });
});
