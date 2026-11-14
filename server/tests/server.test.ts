import { beforeEach, describe, expect, it } from "vitest";
import { canSee, createApp } from "../src/app.ts";
import { freshStore } from "./mongo.ts";

let app: ReturnType<typeof createApp>;
let ip = 0;

beforeEach(async () => {
  app = createApp(await freshStore());
});

async function call(method: string, path: string, opts: { token?: string; body?: unknown; ip?: string } = {}) {
  const res = await app.request(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": opts.ip ?? `10.0.0.${++ip % 250}`,
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

async function signup(username: string, password = "correct horse battery") {
  const r = await call("POST", "/auth/signup", { body: { username, display_name: username[0].toUpperCase() + username.slice(1), email: `${username}@example.com`, password } });
  expect(r.status).toBe(201);
  return r.json.token as string;
}

async function befriend(a: string, ta: string, b: string, tb: string) {
  await call("POST", "/friends/requests", { token: ta, body: { username: b } });
  const r = await call("POST", `/friends/requests/${a}/accept`, { token: tb });
  expect(r.json.relation).toBe("friend");
}

const book = (key: string, status: string, extra: Record<string, unknown> = {}) => ({
  book_key: key, title: `Title ${key}`, author: "Someone", cover_id: 1, status, updated_at: "2026-11-01 10:00:00", ...extra,
});

describe("accounts", () => {
  it("validates sign-up and rejects duplicates", async () => {
    expect((await call("POST", "/auth/signup", { body: { username: "A!", email: "x@y.z", password: "longenough1" } })).status).toBe(400);
    expect((await call("POST", "/auth/signup", { body: { username: "ann", email: "bad", password: "longenough1" } })).status).toBe(400);
    expect((await call("POST", "/auth/signup", { body: { username: "ann", email: "a@b.co", password: "short" } })).status).toBe(400);
    await signup("ann");
    expect((await call("POST", "/auth/signup", { body: { username: "ANN", email: "other@b.co", password: "longenough1" } })).status).toBe(409);
  });

  it("logs in by username or email, and logout revokes the token", async () => {
    await signup("ann");
    expect((await call("POST", "/auth/login", { body: { login: "ann", password: "wrong password!" } })).status).toBe(401);
    const byEmail = await call("POST", "/auth/login", { body: { login: "ANN@example.com", password: "correct horse battery" } });
    expect(byEmail.status).toBe(200);
    const token = byEmail.json.token;
    expect((await call("GET", "/me", { token })).json.username).toBe("ann");
    await call("POST", "/auth/logout", { token });
    expect((await call("GET", "/me", { token })).status).toBe(401);
  });

  it("stores only hashed passwords and session tokens", async () => {
    const store = await freshStore();
    app = createApp(store);
    const token = await signup("ann");
    const row = (await store.users.findOne({}))!;
    expect(row.password_hash.startsWith("scrypt$")).toBe(true);
    expect(row.password_hash).not.toContain("correct horse");
    expect(await store.sessions.findOne({ _id: token })).toBeNull(); // only the hash is stored
    expect(await store.sessions.countDocuments({})).toBe(1);
  });

  it("rate-limits repeated login attempts", async () => {
    await signup("ann");
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await call("POST", "/auth/login", { ip: "9.9.9.9", body: { login: "ann", password: "nope nope nope" } })).status;
    expect(last).toBe(429);
  });

  it("deleting the account removes every server-side row", async () => {
    const store = await freshStore();
    app = createApp(store);
    const ta = await signup("ann");
    const tb = await signup("bob");
    await befriend("ann", ta, "bob", tb);
    await call("POST", "/sync", { token: ta, body: { books: [book("OL1W", "read")], reviews: [{ client_id: "r1", book_key: "OL1W", book_title: "T", body: "x", review_date: "2026-01-01", visibility: "friends", updated_at: "x" }] } });
    expect((await call("DELETE", "/me", { token: ta, body: { password: "wrong" } })).status).toBe(403);
    expect((await call("DELETE", "/me", { token: ta, body: { password: "correct horse battery" } })).status).toBe(200);
    for (const coll of [store.books, store.reviews, store.events, store.sessions, store.vault] as const) {
      expect(await (coll as typeof store.books).countDocuments({ user_id: 1 })).toBe(0);
    }
    expect(await store.friends.countDocuments({ $or: [{ user_id: 1 }, { friend_id: 1 }] })).toBe(0);
    expect(await store.users.countDocuments({ _id: 1 })).toBe(0);
    expect((await call("GET", "/friends", { token: tb })).json).toEqual([]);
  });
});

describe("privacy", () => {
  it("visibility matrix", () => {
    expect(canSee("public", "public", "none")).toBe(true);
    expect(canSee("public", "friends", "none")).toBe(false);
    expect(canSee("public", "friends", "friend")).toBe(true);
    expect(canSee("friends", "public", "none")).toBe(false);
    expect(canSee("friends", "public", "friend")).toBe(true);
    expect(canSee("public", "private", "friend")).toBe(false);
    expect(canSee("private", "public", "friend")).toBe(false);
    expect(canSee("private", "private", "self")).toBe(true);
  });

  it("non-friends never receive friends-only or private-profile data (B-S2)", async () => {
    const ta = await signup("ann");
    const tb = await signup("bob");
    const tc = await signup("cat");
    await befriend("ann", ta, "bob", tb);
    await call("PATCH", "/me", { token: ta, body: { profile_visibility: "public" } });
    await call("POST", "/sync", {
      token: ta,
      body: {
        books: [book("OL1W", "read", { rating: 4.5 })],
        reviews: [
          { client_id: "pub", book_key: "OL1W", book_title: "T", body: "public review", review_date: "2026-01-01", visibility: "public", updated_at: "x" },
          { client_id: "fr", book_key: "OL1W", book_title: "T", body: "friends review", review_date: "2026-01-02", visibility: "friends", updated_at: "x" },
        ],
      },
    });
    const bobSees = (await call("GET", "/users/ann/reviews", { token: tb })).json.map((r: any) => r.client_id).sort();
    const catSees = (await call("GET", "/users/ann/reviews", { token: tc })).json.map((r: any) => r.client_id);
    expect(bobSees).toEqual(["fr", "pub"]);
    expect(catSees).toEqual(["pub"]);

    await call("PATCH", "/me", { token: ta, body: { profile_visibility: "friends" } });
    expect((await call("GET", "/users/ann/reviews", { token: tc })).json).toEqual([]);
    const catProfile = (await call("GET", "/users/ann", { token: tc })).json;
    expect(catProfile.visible).toBe(false);
    expect(catProfile.recent).toBeUndefined();

    await call("PATCH", "/me", { token: ta, body: { profile_visibility: "private" } });
    expect((await call("GET", "/users/ann/reviews", { token: tb })).json).toEqual([]);
    expect((await call("GET", "/users/ann", { token: tb })).json.visible).toBe(false);
    expect((await call("GET", "/users/search?q=an", { token: tc })).json).toEqual([]); // private: not discoverable by prefix
    expect((await call("GET", "/users/search?q=ann", { token: tc })).json.length).toBe(1); // exact username still works
  });

  it("refuses uploads marked private", async () => {
    const ta = await signup("ann");
    const r = await call("POST", "/sync", { token: ta, body: { reviews: [{ client_id: "x", book_key: "k", book_title: "t", body: "b", review_date: "2026-01-01", visibility: "private", updated_at: "x" }] } });
    expect(r.status).toBe(400);
  });

  it("share_activity off hides books and reading events from friends", async () => {
    const ta = await signup("ann");
    const tb = await signup("bob");
    await befriend("ann", ta, "bob", tb);
    await call("POST", "/sync", { token: ta, body: { books: [book("OL1W", "want_to_read")] } });
    await call("POST", "/sync", { token: ta, body: { books: [book("OL1W", "read")] } });
    expect((await call("GET", "/feed", { token: tb })).json.events.map((e: any) => e.kind)).toContain("finished");
    await call("PATCH", "/me", { token: ta, body: { share_activity: false } });
    expect((await call("GET", "/feed", { token: tb })).json.events).toEqual([]);
    expect((await call("GET", "/books/OL1W/friends", { token: tb })).json).toEqual([]);
    expect((await call("GET", "/users/ann", { token: tb })).json.counts).toBeNull();
  });
});

describe("friends", () => {
  it("request → accept; mutual requests auto-accept; decline; remove", async () => {
    const ta = await signup("ann");
    const tb = await signup("bob");
    const tc = await signup("cat");
    expect((await call("POST", "/friends/requests", { token: ta, body: { username: "bob" } })).json.relation).toBe("outgoing");
    expect((await call("GET", "/friends/requests", { token: tb })).json.incoming.map((u: any) => u.username)).toEqual(["ann"]);
    expect((await call("GET", "/users/ann", { token: tb })).json.relation).toBe("incoming");
    await call("POST", "/friends/requests/ann/accept", { token: tb });
    expect((await call("GET", "/friends", { token: ta })).json.map((u: any) => u.username)).toEqual(["bob"]);

    await call("POST", "/friends/requests", { token: tc, body: { username: "ann" } });
    expect((await call("POST", "/friends/requests", { token: ta, body: { username: "cat" } })).json.relation).toBe("friend");

    await call("DELETE", "/friends/bob", { token: ta });
    expect((await call("GET", "/friends", { token: tb })).json).toEqual([]);

    await call("POST", "/friends/requests", { token: tb, body: { username: "cat" } });
    await call("POST", "/friends/requests/bob/decline", { token: tc });
    expect((await call("GET", "/friends/requests", { token: tb })).json.outgoing).toEqual([]);
    expect((await call("POST", "/friends/requests", { token: ta, body: { username: "nobody" } })).status).toBe(404);
  });
});

describe("sync and feed", () => {
  it("first sync creates one 'joined' event; later changes create activity; re-sync is idempotent", async () => {
    const ta = await signup("ann");
    const tb = await signup("bob");
    await befriend("ann", ta, "bob", tb);
    const library = [book("OL1W", "read", { rating: 4 }), book("OL2W", "want_to_read"), book("OL3W", "reading")];
    const first = await call("POST", "/sync", { token: ta, body: { books: library } });
    expect(first.json).toMatchObject({ books: 3, first: true, events: 1 });
    expect((await call("GET", "/feed", { token: tb })).json.events.map((e: any) => [e.kind, e.detail])).toEqual([["joined", { books: 3, read: 1 }]]);

    const again = await call("POST", "/sync", { token: ta, body: { books: library } });
    expect(again.json.events).toBe(0);

    const changed = [book("OL1W", "read", { rating: 4.5 }), book("OL2W", "reading"), book("OL3W", "read", { rating: 5, finish_date: "2026-11-10" })];
    expect((await call("POST", "/sync", { token: ta, body: { books: changed } })).json.events).toBe(3);
    const kinds = (await call("GET", "/feed", { token: tb })).json.events.map((e: any) => `${e.kind}:${e.book_key}`);
    expect(kinds.slice(0, 3).sort()).toEqual(["finished:OL3W", "rated:OL1W", "started:OL2W"]);
  });

  it("removing a review or book (via present) removes it and its events", async () => {
    const ta = await signup("ann");
    const tb = await signup("bob");
    await befriend("ann", ta, "bob", tb);
    await call("POST", "/sync", { token: ta, body: { books: [book("OL0W", "want_to_read")] } });
    const review = { client_id: "r1", book_key: "OL1W", book_title: "T", body: "great", review_date: "2026-11-01", visibility: "friends", updated_at: "x" };
    await call("POST", "/sync", { token: ta, body: { books: [book("OL1W", "read")], reviews: [review] } });
    expect((await call("GET", "/feed", { token: tb })).json.events.map((e: any) => e.kind)).toContain("reviewed");
    await call("POST", "/sync", { token: ta, body: { present: { books: ["OL0W"], reviews: [], lists: [] } } });
    const after = (await call("GET", "/feed", { token: tb })).json.events.map((e: any) => e.kind);
    expect(after).not.toContain("reviewed");
    expect(after).not.toContain("finished");
    expect((await call("GET", "/users/ann/reviews", { token: tb })).json).toEqual([]);
  });

  it("lists sync with items and appear on the profile", async () => {
    const ta = await signup("ann");
    const tb = await signup("bob");
    await befriend("ann", ta, "bob", tb);
    await call("POST", "/sync", { token: ta, body: { books: [book("OL9W", "read")] } });
    await call("POST", "/sync", { token: ta, body: { lists: [{ client_id: "l1", name: "Essential Christie", visibility: "friends", items: [{ book_key: "OL1W", title: "Orient Express", cover_id: 5 }], updated_at: "x" }] } });
    const lists = (await call("GET", "/users/ann/lists", { token: tb })).json;
    expect(lists[0]).toMatchObject({ name: "Essential Christie", items: [{ book_key: "OL1W", title: "Orient Express", cover_id: 5 }] });
    expect((await call("GET", "/feed", { token: tb })).json.events[0]).toMatchObject({ kind: "listed", title: "Essential Christie", detail: "1" });
  });

  it("book page: friends' status, rating and visible review", async () => {
    const ta = await signup("ann");
    const tb = await signup("bob");
    await befriend("ann", ta, "bob", tb);
    await call("POST", "/sync", {
      token: ta,
      body: { books: [book("OL1W", "read", { rating: 4.5, favourite: true })], reviews: [{ client_id: "r", book_key: "OL1W", book_title: "T", title: "Wow", body: "Loved it", review_date: "2026-11-01", visibility: "friends", updated_at: "x" }] },
    });
    const r = (await call("GET", "/books/OL1W/friends", { token: tb })).json;
    expect(r).toEqual([{ user: { username: "ann", display_name: "Ann" }, status: "read", rating: 4.5, finish_date: null, favourite: true, review: { title: "Wow", body: "Loved it", spoilers: false, review_date: "2026-11-01" } }]);
  });

  it("validates sync payloads", async () => {
    const ta = await signup("ann");
    expect((await call("POST", "/sync", { token: ta, body: { books: [book("OL1W", "bogus")] } })).status).toBe(400);
    expect((await call("POST", "/sync", { token: ta, body: { books: [book("OL1W", "read", { rating: 4.3 })] } })).status).toBe(400);
    expect((await call("POST", "/sync", { body: {} })).status).toBe(401);
  });

  it("first push of a 5,000-book library completes in under 3 s (B-S3)", async () => {
    const ta = await signup("ann");
    const books = Array.from({ length: 5000 }, (_, i) => book(`OL${i}W`, i % 3 ? "read" : "want_to_read", { rating: i % 3 ? 0.5 * (1 + (i % 10)) : null }));
    const t = performance.now();
    const r = await call("POST", "/sync", { token: ta, body: { books, present: { books: books.map((b) => b.book_key) } } });
    const ms = performance.now() - t;
    expect(r.json.books).toBe(5000);
    expect(ms).toBeLessThan(3000);
    console.log(`B-S3: 5,000-book first sync in ${ms.toFixed(0)} ms`);
  });
});

describe("library vault", () => {
  const row = (uid: string, updated_at: string, data: Record<string, unknown> = { reading_status: "read" }) => ({ tbl: "personal_books", uid, updated_at, data });

  it("push/pull round trip with cursor; last writer wins; tombstones", async () => {
    const ta = await signup("ann");
    const p1 = await call("POST", "/vault/push", { token: ta, body: { changes: [row("pb:OL1W", "2026-11-01 10:00:00.000"), row("pb:OL2W", "2026-11-01 10:00:00.000")] } });
    expect(p1.json).toMatchObject({ accepted: 2, stale: 0 });
    const all = await call("GET", "/vault/pull?since=0", { token: ta });
    expect(all.json.changes.map((x: any) => x.uid)).toEqual(["pb:OL1W", "pb:OL2W"]);

    // older write loses, newer wins
    const p2 = await call("POST", "/vault/push", { token: ta, body: { changes: [row("pb:OL1W", "2026-10-01 00:00:00.000", { reading_status: "dnf" }), row("pb:OL2W", "2026-11-02 00:00:00.000", { reading_status: "reading" })] } });
    expect(p2.json).toMatchObject({ accepted: 1, stale: 1 });
    const since = await call("GET", `/vault/pull?since=${all.json.cursor}`, { token: ta });
    expect(since.json.changes).toEqual([{ tbl: "personal_books", uid: "pb:OL2W", updated_at: "2026-11-02 00:00:00.000", deleted: false, data: { reading_status: "reading" } }]);

    await call("POST", "/vault/push", { token: ta, body: { changes: [{ tbl: "personal_books", uid: "pb:OL1W", updated_at: "2026-11-03 00:00:00.000", deleted: true }] } });
    const del = await call("GET", `/vault/pull?since=${since.json.cursor}`, { token: ta });
    expect(del.json.changes[0]).toMatchObject({ uid: "pb:OL1W", deleted: true, data: null });
  });

  it("is readable only by its owner, never by friends (B-M2)", async () => {
    const ta = await signup("ann");
    const tb = await signup("bob");
    await befriend("ann", ta, "bob", tb);
    await call("POST", "/vault/push", { token: ta, body: { changes: [{ tbl: "personal_notes", uid: "n1", updated_at: "x", data: { note: "secret note" } }] } });
    const bobPull = await call("GET", "/vault/pull?since=0", { token: tb });
    expect(bobPull.json.changes).toEqual([]);
    expect(JSON.stringify(await call("GET", "/users/ann", { token: tb }))).not.toContain("secret note");
    expect(JSON.stringify(await call("GET", "/feed", { token: tb }))).not.toContain("secret note");
  });

  it("validates tables and paginates", async () => {
    const ta = await signup("ann");
    expect((await call("POST", "/vault/push", { token: ta, body: { changes: [{ tbl: "users", uid: "x", updated_at: "x", data: {} }] } })).status).toBe(400);
    const many = Array.from({ length: 30 }, (_, i) => row(`pb:OL${i}W`, "2026-11-01 00:00:00.000"));
    await call("POST", "/vault/push", { token: ta, body: { changes: many } });
    const page = await call("GET", "/vault/pull?since=0&limit=20", { token: ta });
    expect(page.json.changes).toHaveLength(20);
    expect(page.json.more).toBe(true);
    const rest = await call("GET", `/vault/pull?since=${page.json.cursor}&limit=20`, { token: ta });
    expect(rest.json.changes).toHaveLength(10);
    expect(rest.json.more).toBe(false);
  });
});
