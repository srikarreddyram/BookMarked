import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../server/src/app.ts";
import { freshStore } from "../server/tests/mongo.ts";
import { setDb } from "../src/lib/db";
import { addNote, addToLibrary, saveReview, setRating, setStatus } from "../src/lib/repo/library";
import { addToList, createList, updateList } from "../src/lib/repo/lists";
import { buildSnapshot, getAccount, setFetcher, signIn, signOut, signUp, social, syncNow, workIdForKey } from "../src/lib/social";
import { nodeDb, seedCatalogue } from "./helpers";

const SERVER = "http://bookmarked.test";

async function installServer() {
  const app = createApp(await freshStore());
  setFetcher(((input: RequestInfo | URL, init?: RequestInit) => app.request(String(input).replace(SERVER, ""), init)) as typeof fetch);
}

function device() {
  const d = nodeDb();
  seedCatalogue(d.raw);
  return d;
}

beforeEach(installServer);

describe("snapshot privacy", () => {
  it("never includes private reviews, private lists, notes or sessions", async () => {
    setDb(device());
    const pb = await addToLibrary(1, "read", { date: "2026-03-01" });
    await setRating(pb, 4.5);
    await saveReview(pb, { title: null, review_body: "shared", contains_spoilers: false, review_date: "2026-03-02" });
    await saveReview(pb, { title: null, review_body: "secret", contains_spoilers: false, review_date: "2026-03-02", visibility: "private" });
    await addNote(pb, "my private note");
    const pub = await createList("Shared list");
    await addToList(pub, 1);
    const priv = await createList("Private list");
    await updateList(priv, { visibility: "private" });

    const snap = await buildSnapshot();
    const json = JSON.stringify(snap);
    expect(snap.books).toEqual([expect.objectContaining({ book_key: "OL1W", status: "read", rating: 4.5, finish_date: "2026-03-01" })]);
    expect(snap.reviews.map((r) => r.body)).toEqual(["shared"]);
    expect(snap.lists.map((l) => l.name)).toEqual(["Shared list"]);
    expect(snap.lists[0].items).toEqual([expect.objectContaining({ book_key: "OL1W", title: "Dune" })]);
    expect(json).not.toContain("secret");
    expect(json).not.toContain("my private note");
    expect(json).not.toContain("Private list");
  });
});

describe("two readers, one server", () => {
  it("sign up, befriend, sync, and see each other's activity", async () => {
    const ann = device();
    const bob = device();

    setDb(ann);
    await signUp(SERVER, { username: "ann", display_name: "Ann", email: "ann@example.com", password: "a long password" });
    const pb = await addToLibrary(4, "want_to_read");
    expect((await syncNow()).status).toBe("idle"); // first sync: one "joined" event

    setDb(bob);
    await signUp(SERVER, { username: "bob", display_name: "Bob", email: "bob@example.com", password: "another long one" });
    await social.request("ann");

    setDb(ann);
    expect((await social.requests()).incoming.map((u) => u.username)).toEqual(["bob"]);
    await social.accept("bob");
    await setStatus(pb, "read", { date: "2026-11-01" });
    await setRating(pb, 5);
    await saveReview(pb, { title: "Perfect", review_body: "A train, a murder, a twist.", contains_spoilers: false, review_date: "2026-11-02" });
    await syncNow();

    setDb(bob);
    const feed = (await social.feed()).events;
    expect(feed.map((e) => e.kind).sort()).toEqual(["finished", "joined", "reviewed"]);
    const finished = feed.find((e) => e.kind === "finished")!;
    expect(finished).toMatchObject({ user: { username: "ann" }, title: "Murder on the Orient Express", rating: 5 });
    expect(await workIdForKey(finished.book_key!)).toBe(4); // resolves to Bob's local copy of the work

    const panel = await social.bookFriends("OL4W");
    expect(panel[0]).toMatchObject({ user: { username: "ann" }, status: "read", rating: 5, review: { title: "Perfect" } });
    const profile = await social.profile("ann");
    expect(profile).toMatchObject({ relation: "friend", visible: true, counts: { read: 1 } });
  });

  it("signing out forgets the token; signing back in works", async () => {
    setDb(device());
    await signUp(SERVER, { username: "cat", display_name: "Cat", email: "cat@example.com", password: "purr purr purr" });
    await signOut();
    expect(await getAccount()).toBeNull();
    expect((await syncNow()).status).toBe("signed-out");
    await signIn(SERVER, "cat", "purr purr purr");
    expect((await getAccount())?.user.username).toBe("cat");
  });

  it("an unreachable server never breaks local use (B-S4)", async () => {
    setDb(device());
    await signUp(SERVER, { username: "dan", display_name: "Dan", email: "dan@example.com", password: "offline offline" });
    setFetcher((() => Promise.reject(new TypeError("network down"))) as typeof fetch);
    await addToLibrary(1, "reading");
    const s = await syncNow();
    expect(s.status).toBe("offline");
    expect(s.message).toMatch(/offline/);
    expect((await getAccount())?.user.username).toBe("dan"); // still signed in, will retry
  });
});

describe("upgrade privacy", () => {
  it("reviews and lists that existed before migration 0002 stay private", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const raw = new DatabaseSync(":memory:");
    const dir = join(import.meta.dirname, "..", "db", "migrations");
    raw.exec(readFileSync(join(dir, "0001_init.sql"), "utf8"));
    raw.exec(`INSERT INTO works(title) VALUES ('Old'); INSERT INTO personal_books(work_id) VALUES (1);
      INSERT INTO personal_reviews(personal_book_id, review_body) VALUES (1, 'written under v1');
      INSERT INTO custom_lists(name) VALUES ('old list');`);
    raw.exec(readFileSync(join(dir, "0002_social.sql"), "utf8"));
    expect(raw.prepare("SELECT visibility FROM personal_reviews").get()).toEqual({ visibility: "private" });
    expect(raw.prepare("SELECT visibility FROM custom_lists").get()).toEqual({ visibility: "private" });
    raw.exec(`INSERT INTO personal_reviews(personal_book_id, review_body) VALUES (1, 'new')`);
    expect(raw.prepare("SELECT visibility FROM personal_reviews WHERE review_body = 'new'").get()).toEqual({ visibility: "friends" });
  });
});
