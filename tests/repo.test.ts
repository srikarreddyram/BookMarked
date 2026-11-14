import { beforeEach, describe, expect, it } from "vitest";
import { authorStats, discoveryShelf, getSeries, getWork, createManualWork } from "../src/lib/repo/catalogue";
import { diary, calendarMonth } from "../src/lib/repo/diary";
import { applyCsvImport, exportJson, importJson, matchCsv, normaliseCsvRows, parseCsv } from "../src/lib/repo/io";
import {
  addToLibrary, getPersonalBook, libraryCounts, libraryQuery, logRead, rateWork, readsFor, removeFromLibrary,
  saveReview, setRating, setStatus, updateProgress, createShelf, setShelf,
} from "../src/lib/repo/library";
import { addToList, createList, getList, reorderList, removeFromList } from "../src/lib/repo/lists";
import { recentSearches, recordSearch, searchWorks, suggest } from "../src/lib/repo/search";
import { distributions, generalStats, streaks, wrapped, yearStats } from "../src/lib/repo/stats";
import { setupDb } from "./helpers";

let d: ReturnType<typeof setupDb>;
beforeEach(() => {
  d = setupDb();
});

describe("catalogue", () => {
  it("loads full work detail with per-source ratings kept separate", async () => {
    const w = (await getWork(1))!;
    expect(w.title).toBe("Dune");
    expect(w.authors.map((a) => a.name)).toEqual(["Frank Herbert"]);
    expect(w.editions).toHaveLength(2);
    expect(w.editions[0].isbn_13).toBe("9780441172719"); // ISBN edition ranked first
    expect(w.ratings.map((r) => [r.source, r.average_rating])).toEqual([["google_books", 4.0], ["openlibrary", 4.3]]);
    expect(w.series[0]).toMatchObject({ name: "Dune", reading_order: 1, total: 3 });
  });

  it("series completion follows personal status", async () => {
    await addToLibrary(1, "read");
    await addToLibrary(2, "read");
    const s = (await getSeries(1))!;
    expect(s.works.map((w) => w.title)).toEqual(["Dune", "Dune Messiah", "Children of Dune"]);
    expect(s.read).toBe(2);
    expect(s.completion).toBeCloseTo(2 / 3);
  });

  it("discovery shelves use real data only", async () => {
    const mystery = await discoveryShelf("essential-mystery");
    expect(mystery.map((w) => w.title)).toEqual(["Murder on the Orient Express", "The Murder of Roger Ackroyd"]);
    const rated = await discoveryShelf("highly-rated");
    expect(rated.every((w) => (w.ol_count ?? 0) >= 25)).toBe(true);
    expect(await discoveryShelf("award-winning")).toEqual([]); // no award data → empty, never invented
  });

  it("manual works are searchable and linked to an existing author", async () => {
    const id = await createManualWork({ title: "Swami and Friends", author: "R. K. Narayan", year: 1935 });
    const res = await searchWorks("swami");
    expect(res.works[0].id).toBe(id);
    expect(res.works[0].authors).toBe("R. K. Narayan");
  });
});

describe("search", () => {
  it("prefix matches and ranks by relevance blended with readership", async () => {
    const r = await searchWorks("dun");
    expect(r.works[0].title).toBe("Dune");
    expect(r.works.map((w) => w.title)).toContain("Children of Dune");
  });
  it("matches authors and series names", async () => {
    expect((await searchWorks("christie")).works).toHaveLength(2);
    expect((await searchWorks("poirot")).works.map((w) => w.id).sort()).toEqual([4, 5]);
  });
  it("looks up ISBN-10 and ISBN-13 exactly", async () => {
    expect((await searchWorks("978-0-441-17271-9")).works[0].title).toBe("Dune");
    expect((await searchWorks("0441172717")).isbnMatch).toBe(true);
  });
  it("corrects typos from the catalogue vocabulary", async () => {
    const r = await searchWorks("pride and prejudise");
    expect(r.correction).toBe("pride and prejudice");
    expect(r.works[0].title).toBe("Pride and Prejudice");
    const r2 = await searchWorks("agatah christie");
    expect(r2.works.length).toBe(2);
  });
  it("filters and sorts", async () => {
    const r = await searchWorks("murder", { sort: "year_asc" });
    expect(r.works.map((w) => w.first_publish_year)).toEqual([1926, 1934]);
    expect((await searchWorks("dune", { filters: { decade: 1960 } })).works).toHaveLength(2);
  });
  it("suggests works and authors, and records history", async () => {
    const s = await suggest("aus");
    expect(s.authors[0].name).toBe("Jane Austen");
    await recordSearch("dune");
    await recordSearch("emma");
    await recordSearch("dune");
    expect(await recentSearches()).toEqual(["dune", "emma"]);
  });
});

describe("library lifecycle", () => {
  it("add → reading → progress → read keeps reads and sessions consistent", async () => {
    const pb = await addToLibrary(1, "want_to_read");
    expect((await getPersonalBook(1))!.total_pages).toBe(412);
    await setStatus(pb, "reading", { date: "2026-03-01" });
    await updateProgress(pb, 100, { date: "2026-03-02", minutes: 45 });
    await updateProgress(pb, 250, { date: "2026-03-03" });
    const { finished } = await updateProgress(pb, 999, { date: "2026-03-04" });
    expect(finished).toBe(true);
    await setStatus(pb, "read", { date: "2026-03-04" });
    const book = (await getPersonalBook(1))!;
    expect(book).toMatchObject({ reading_status: "read", start_date: "2026-03-01", finish_date: "2026-03-04", current_page: 412 });
    const reads = await readsFor(pb);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ status: "read", start_date: "2026-03-01", finish_date: "2026-03-04" });
    const sessions = d.raw.prepare("SELECT pages_read FROM reading_sessions ORDER BY id").all();
    expect(sessions.map((s: any) => s.pages_read)).toEqual([100, 150, 162]);
  });

  it("re-reads create a second read; adding is idempotent", async () => {
    const pb = await addToLibrary(8, "read", { date: "2020-05-01" });
    expect(await addToLibrary(8, "read")).toBe(pb);
    await setStatus(pb, "reading", { date: "2026-01-10" });
    await setStatus(pb, "read", { date: "2026-02-01" });
    expect(await readsFor(pb)).toHaveLength(2);
  });

  it("progress on a want-to-read book starts it", async () => {
    const pb = await addToLibrary(6);
    await updateProgress(pb, 20);
    expect((await getPersonalBook(6))!.reading_status).toBe("reading");
  });

  it("ratings are half-star only; rating an unlisted work adds it as read", async () => {
    const pb = await addToLibrary(4);
    await setRating(pb, 4.5);
    await expect(setRating(pb, 4.3)).rejects.toThrow();
    await rateWork(9, 3.5);
    const emma = (await getPersonalBook(9))!;
    expect(emma.reading_status).toBe("read");
    expect(emma.rating).toBe(3.5);
  });

  it("removal deletes personal data but never the catalogue work", async () => {
    const pb = await addToLibrary(4, "read");
    await saveReview(pb, { title: "x", review_body: "y", contains_spoilers: false, review_date: "2026-01-01" });
    await removeFromLibrary(pb);
    expect(await getPersonalBook(4)).toBeUndefined();
    expect((await getWork(4))!.title).toBe("Murder on the Orient Express");
    expect(d.raw.prepare("SELECT count(*) AS n FROM personal_reviews").get()).toEqual({ n: 0 });
  });

  it("filters and sorts the library", async () => {
    await addToLibrary(1, "read", { date: "2026-01-05" });
    await addToLibrary(4, "read", { date: "2026-02-05" });
    await addToLibrary(8, "want_to_read");
    await setRating((await getPersonalBook(4))!.id, 5);
    await setRating((await getPersonalBook(1))!.id, 4);
    expect((await libraryQuery({ status: "read" }, "rating", true)).map((r) => r.title)).toEqual(["Murder on the Orient Express", "Dune"]);
    expect((await libraryQuery({ authorId: 1 })).map((r) => r.id)).toEqual([1]);
    expect((await libraryQuery({ yearTo: 1900 })).map((r) => r.title)).toEqual(["Pride and Prejudice"]);
    expect((await libraryQuery({ text: "agatha" })).length).toBe(1);
    const shelf = await createShelf("Holiday");
    await setShelf((await getPersonalBook(8))!.id, shelf, true);
    expect((await libraryQuery({ shelfId: shelf })).map((r) => r.id)).toEqual([8]);
    expect(await libraryCounts()).toMatchObject({ all: 3, read: 2, want_to_read: 1 });
  });
});

describe("lists", () => {
  it("adds, reorders atomically, removes", async () => {
    const id = await createList("Desert & detectives", "A test");
    for (const w of [1, 4, 8]) await addToList(id, w);
    expect(await addToList(id, 4)).toBe(false); // no duplicates
    await reorderList(id, [8, 1, 4]);
    expect((await getList(id))!.items.map((i) => i.id)).toEqual([8, 1, 4]);
    await removeFromList(id, 1);
    expect((await getList(id))!.items.map((i) => i.id)).toEqual([8, 4]);
  });
});

describe("statistics (hand-computed fixture)", () => {
  beforeEach(async () => {
    // 2026: Dune (412p, Mar, rated 5), Orient Express (256p, Mar, rated 4), Emma (474p, year-only precision)
    // 2025: Pride and Prejudice (432p, Dec, rated 4.5)
    const dune = await addToLibrary(1, "reading", { date: "2026-03-01" });
    await updateProgress(dune, 200, { date: "2026-03-02" });
    await updateProgress(dune, 412, { date: "2026-03-03" });
    await setStatus(dune, "read", { date: "2026-03-05" });
    await setRating(dune, 5);
    const oe = await addToLibrary(4, "reading", { date: "2026-03-04" });
    await setStatus(oe, "read", { date: "2026-03-06" });
    await setRating(oe, 4);
    const emma = await addToLibrary(9, "want_to_read");
    await logRead(emma, { status: "read", start_date: null, start_date_precision: "unknown", finish_date: "2026", finish_date_precision: "year" });
    const pp = await addToLibrary(8, "read", { date: "2025-12-20" });
    await setRating(pp, 4.5);
    await addToLibrary(6, "want_to_read");
  });

  it("year totals never guess months", async () => {
    const y = await yearStats(2026);
    expect(y.books).toBe(3);
    expect(y.pages).toBe(412 + 256 + 474);
    expect(y.without_month).toBe(1);
    expect(y.months[2]).toEqual({ month: 3, books: 2, pages: 668 });
    expect(y.months.reduce((s, m) => s + m.books, 0)).toBe(2);
    expect(y.avg_rating).toBe(4.5);
    expect(y.top_authors[0]).toMatchObject({ name: expect.any(String), n: 1 });
    expect(y.highest_rated[0].title).toBe("Dune");
  });

  it("general stats", async () => {
    const g = await generalStats();
    expect(g).toMatchObject({ books_read: 4, currently_reading: 0, want_to_read: 1, rated: 3, authors_read: 3, series_completed: 0 });
    expect(g.avg_rating).toBe(4.5);
    expect(g.pages_read).toBe(412 + 256 + 474 + 432);
  });

  it("completion time uses only day-precision reads; streaks from activity days", async () => {
    const dist = await distributions(2026);
    // Dune: Mar 1 → Mar 5 = 5 days; Orient Express: Mar 4 → Mar 6 = 3 days.
    expect(dist.avg_completion_days).toBe(4);
    expect(dist.completion_sample).toBe(2);
    expect(dist.fastest).toMatchObject({ title: "Murder on the Orient Express", days: 3 });
    // Activity days: sessions 2,3 + finishes 5,6 → longest streak 2.
    expect(dist.streak.longest).toBe(2);
    expect(dist.longest[0].title).toBe("Emma");
  });

  it("streak helper", () => {
    expect(streaks(["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-05"], "2026-01-06")).toEqual({
      current: 1, longest: 3, longest_end: "2026-01-03",
    });
    expect(streaks([], "2026-01-01").current).toBe(0);
  });

  it("wrapped summary", async () => {
    const w = await wrapped(2026);
    expect(w.stats.books).toBe(3);
    expect(w.favourite!.title).toBe("Dune");
    expect(w.first_book!.title).toBe("Dune");
    expect(w.last_book!.title).toBe("Murder on the Orient Express");
    expect(w.highest_rated_author).toBeNull(); // needs ≥ 2 rated books by one author
  });

  it("diary and calendar", async () => {
    const entries = await diary({ year: 2026 });
    expect(entries[0]).toMatchObject({ kind: "finished", title: "Murder on the Orient Express", date: "2026-03-06" });
    expect(entries.filter((e) => e.kind === "session")).toHaveLength(2);
    const cal = await calendarMonth(2026, 3);
    expect(cal.get("2026-03-05")!.finished[0].title).toBe("Dune");
    expect(cal.get("2026-03-02")!.pages).toBe(200);
  });

  it("author stats", async () => {
    expect(await authorStats(1)).toMatchObject({ in_catalogue: 3, read: 1, avg_rating: 5, unread: 2 });
  });
});

describe("import / export", () => {
  it("JSON round-trips all personal data", async () => {
    const pb = await addToLibrary(1, "read", { date: "2026-03-05" });
    await setRating(pb, 4.5);
    await saveReview(pb, { title: "Spice", review_body: "**Great**", contains_spoilers: true, review_date: "2026-03-06" });
    const s = await createShelf("Sci-fi");
    await setShelf(pb, s, true);
    const l = await createList("Faves");
    await addToList(l, 1);
    await addToList(l, 8);
    const dump = await exportJson();

    const fresh = setupDb(); // empty personal data, same catalogue
    const summary = await importJson(JSON.parse(JSON.stringify(dump)));
    expect(summary).toMatchObject({ added: 1, lists: 1, created_manual: 0 });
    const again = await exportJson();
    const strip = (x: typeof dump) => ({ ...x, exported_at: "" });
    expect(strip(again).books).toEqual(strip(dump).books);
    expect(again.lists.map((x) => x.items.map((i) => i.title))).toEqual([["Dune", "Pride and Prejudice"]]);
    expect(fresh).toBeTruthy();
  });

  it("Goodreads CSV: parses quoted fields, matches by ISBN/exact, flags uncertain", async () => {
    const csv = [
      "Book Id,Title,Author,ISBN,ISBN13,My Rating,Exclusive Shelf,Date Read,Date Added,Bookshelves,My Review",
      `1,Dune,Frank Herbert,="0441172717",="9780441172719",5,read,2024/01/15,2023/12/01,"sci-fi, read","Loved it, truly"`,
      `2,Emma,Jane Austen,="",="",0,to-read,,2024/02/01,,`,
      `3,"The Guide: A Novel",R.K. Narayan,,,4,read,,2024/03/01,,`,
      `4,A Book That Does Not Exist,Nobody,,,0,to-read,,,,`,
    ].join("\n");
    const books = normaliseCsvRows(parseCsv(csv));
    expect(books[0]).toMatchObject({ isbn: "9780441172719", rating: 5, status: "read", date_read: "2024-01-15", shelves: ["sci-fi"], review: "Loved it, truly" });
    const matches = await matchCsv(books);
    expect(matches.map((m) => m.kind)).toEqual(["isbn", "exact", "uncertain", "none"]);
    expect(matches[2].candidates[0].title).toBe("The Guide");
    const summary = await applyCsvImport([
      { book: matches[0].book, workId: matches[0].workId, createManual: false },
      { book: matches[1].book, workId: matches[1].workId, createManual: false },
      { book: matches[2].book, workId: matches[2].candidates[0].id, createManual: false },
      { book: matches[3].book, workId: null, createManual: true },
    ]);
    expect(summary).toMatchObject({ added: 4, created_manual: 1 });
    const dune = (await getPersonalBook(1))!;
    expect(dune).toMatchObject({ reading_status: "read", finish_date: "2024-01-15", rating: 5 });
  });
});
