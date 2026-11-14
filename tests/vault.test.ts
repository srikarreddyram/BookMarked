import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../server/src/app.ts";
import { freshStore } from "../server/tests/mongo.ts";
import { setDb, type Db } from "../src/lib/db";
import { createManualWork } from "../src/lib/repo/catalogue";
import {
  addNote, addToLibrary, createShelf, deleteNote, getPersonalBook, saveReview, setRating, setShelf, setStatus, updateProgress,
} from "../src/lib/repo/library";
import { addToList, createList, reorderList } from "../src/lib/repo/lists";
import { setGoal } from "../src/lib/repo/settings";
import { getAccount, setFetcher, signIn, signUp } from "../src/lib/social";
import { enableLibrarySync, SPECS, syncLibrary } from "../src/lib/vault";
import { nodeDb, seedCatalogue } from "./helpers";

const SERVER = "http://vault.test";
type Device = ReturnType<typeof nodeDb>;

beforeEach(async () => {
  const app = createApp(await freshStore());
  setFetcher(((input: RequestInfo | URL, init?: RequestInit) => app.request(String(input).replace(SERVER, ""), init)) as typeof fetch);
});

function device(): Device {
  const d = nodeDb();
  seedCatalogue(d.raw);
  return d;
}

async function on<T>(d: Db, fn: () => Promise<T>): Promise<T> {
  setDb(d);
  return fn();
}

async function sync(d: Db) {
  return on(d, async () => syncLibrary((await getAccount())!));
}

/** Library contents keyed by uid, ignoring device-local integer ids. */
function snapshot(d: Device) {
  const out: Record<string, unknown[]> = {};
  for (const s of SPECS) {
    const rows = d.raw.prepare(`SELECT * FROM ${s.tbl} ORDER BY uid`).all() as Record<string, unknown>[];
    out[s.tbl] = rows.map((r) => {
      const keep: Record<string, unknown> = { uid: r.uid };
      for (const c of s.cols) keep[c] = r[c];
      return keep;
    });
  }
  return out;
}

async function twoDevices() {
  const a = device();
  const b = device();
  await on(a, () => signUp(SERVER, { username: "ann", display_name: "Ann", email: "ann@example.com", password: "a long password" }));
  await on(b, () => signIn(SERVER, "ann", "a long password"));
  return { a, b };
}

describe("library sync across devices", () => {
  it("a full library reaches a fresh device identically", async () => {
    const { a, b } = await twoDevices();
    await on(a, async () => {
      const dune = await addToLibrary(1, "reading", { date: "2026-03-01" });
      await updateProgress(dune, 120, { date: "2026-03-02", minutes: 40 });
      await setStatus(dune, "read", { date: "2026-03-05" });
      await setRating(dune, 4.5);
      await saveReview(dune, { title: "Spice", review_body: "Desert power.", contains_spoilers: false, review_date: "2026-03-06", visibility: "private" });
      await addNote(dune, "Litany against fear, p. 8");
      const shelf = await createShelf("Sci-fi");
      await setShelf(dune, shelf, true);
      const list = await createList("Favourites");
      await addToList(list, 1);
      await addToList(list, 8);
      await reorderList(list, [8, 1]);
      await setGoal(2026, 30, null);
      const manual = await createManualWork({ title: "Swami and Friends", author: "R. K. Narayan", year: 1935 });
      await addToLibrary(manual, "want_to_read");
      await enableLibrarySync();
    });
    const pushed = await sync(a);
    expect(pushed.pushed).toBeGreaterThan(10);

    await on(b, enableLibrarySync);
    const pulled = await sync(b);
    expect(pulled.applied).toBeGreaterThan(10);
    expect(snapshot(b)).toEqual(snapshot(a));
    // The hand-added book was recreated on B and linked.
    expect(b.raw.prepare("SELECT w.title FROM personal_books pb JOIN works w ON w.id = pb.work_id WHERE w.metadata_source = 'manual'").get()).toEqual({ title: "Swami and Friends" });
    // No echo: applying remote changes queued nothing on B.
    expect(b.raw.prepare("SELECT count(*) AS n FROM sync_outbox").get()).toEqual({ n: 0 });
  });

  it("concurrent offline edits converge (newest write wins), same book merges, deletions propagate (B-M1)", async () => {
    const { a, b } = await twoDevices();
    await on(a, async () => {
      const pb = await addToLibrary(4, "read");
      await setRating(pb, 3);
      await addNote(pb, "first note");
      await enableLibrarySync();
    });
    await sync(a);
    await on(b, enableLibrarySync);
    await sync(b);

    // Offline on both: A rates 4, then B rates 5 (later); both add Emma independently; A deletes the note; same shelf name on both.
    await on(a, async () => {
      await setRating((await getPersonalBook(4))!.id, 4);
      await addToLibrary(9, "want_to_read");
      const note = a.raw.prepare("SELECT id FROM personal_notes").get() as { id: number };
      await deleteNote(note.id);
      await setShelf((await getPersonalBook(4))!.id, await createShelf("Holiday"), true);
    });
    await new Promise((r) => setTimeout(r, 5)); // B's edit is strictly newer
    await on(b, async () => {
      await setRating((await getPersonalBook(4))!.id, 5);
      await addToLibrary(9, "reading");
      await setShelf((await getPersonalBook(4))!.id, await createShelf("holiday"), true);
    });

    for (let i = 0; i < 2; i++) {
      await sync(a);
      await sync(b);
    }
    expect(snapshot(a)).toEqual(snapshot(b));
    const rating = (d: Device) => d.raw.prepare("SELECT rating FROM personal_ratings pr JOIN personal_books pb ON pb.id = pr.personal_book_id WHERE pb.work_id = 4").get();
    expect(rating(a)).toEqual({ rating: 5 });
    expect(a.raw.prepare("SELECT count(*) AS n FROM personal_books WHERE work_id = 9").get()).toEqual({ n: 1 });
    expect(a.raw.prepare("SELECT reading_status FROM personal_books WHERE work_id = 9").get()).toEqual({ reading_status: "reading" });
    expect(b.raw.prepare("SELECT count(*) AS n FROM personal_notes").get()).toEqual({ n: 0 });
    expect(b.raw.prepare("SELECT count(*) AS n FROM shelves").get()).toEqual({ n: 1 });
  });

  it("initial sync of 5,000 books and 50,000 sessions completes in under 10 s (B-M3)", async () => {
    const { a, b } = await twoDevices();
    // Every install ships the same catalogue: create the 5,000 works on both devices.
    for (const d of [a, b])
      d.raw.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
        INSERT INTO works(open_library_key, title, normalized_title) SELECT 'OLX' || i || 'W', 'Book ' || i, 'book ' || i FROM n`);
    setDb(a);
    a.raw.exec(`INSERT INTO personal_books(work_id, reading_status) SELECT id, 'read' FROM works WHERE open_library_key LIKE 'OLX%'`);
    a.raw.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50000)
      INSERT INTO reading_sessions(personal_book_id, session_date, pages_read) SELECT (i % 5000) + 1, '2026-01-01', 20 FROM n`);
    await enableLibrarySync();
    const t = performance.now();
    await sync(a);
    await on(b, enableLibrarySync);
    const r = await sync(b);
    const ms = performance.now() - t;
    expect(r.applied).toBe(55000);
    expect(b.raw.prepare("SELECT count(*) AS n FROM reading_sessions").get()).toEqual({ n: 50000 });
    expect(ms).toBeLessThan(10_000);
    console.log(`B-M3: 55,000 rows pushed and pulled in ${(ms / 1000).toFixed(1)} s`);
  }, 60_000);
});
