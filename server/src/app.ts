import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import type { AnyBulkWriteOperation } from "mongodb";
import { deleteUserData, type BookDoc, type EventDoc, type ListDoc, type ReviewDoc, type Store, type UserDoc, type VaultDoc, type Vis } from "./db.ts";

type Relation = "self" | "friend" | "outgoing" | "incoming" | "none";
type Env = { Variables: { user: UserDoc } };

const SESSION_DAYS = 30;
const USERNAME = /^[a-z0-9_]{3,20}$/;
const STATUSES = new Set(["want_to_read", "reading", "read", "dnf"]);
const RANK: Record<Vis, number> = { private: 0, friends: 1, public: 2 };

// ───────────── passwords & tokens ─────────────

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(pw: string, stored: string): boolean {
  const [alg, n, salt, hash] = stored.split("$");
  if (alg !== "scrypt") return false;
  const expected = Buffer.from(hash, "base64");
  const got = scryptSync(pw, Buffer.from(salt, "base64"), expected.length, { N: Number(n), r: 8, p: 1 });
  return timingSafeEqual(expected, got);
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isDup = (e: unknown) => (e as { code?: number })?.code === 11000;

class Limiter {
  private hits = new Map<string, number[]>();
  private max: number;
  private windowMs: number;
  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }
  check(key: string): boolean {
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    recent.push(now);
    this.hits.set(key, recent);
    return recent.length <= this.max;
  }
}

/** Effective visibility is the stricter of the item's and the owner's profile. */
export function canSee(item: Vis, profile: Vis, relation: Relation): boolean {
  if (relation === "self") return true;
  const eff = Math.min(RANK[item], RANK[profile]);
  return eff === 2 || (eff === 1 && relation === "friend");
}

const bad = (msg: string, status: 400 | 401 | 403 | 404 | 409 | 429 = 400) => new HTTPException(status, { message: msg });

export interface AppOptions {
  origins?: string[];
}

export function createApp(s: Store, opts: AppOptions = {}) {
  const app = new Hono<Env>();
  const authLimiter = new Limiter(10, 60_000);

  app.use(
    "*",
    cors({
      origin: opts.origins ?? ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", "http://localhost:1420"],
      allowHeaders: ["Authorization", "Content-Type"],
      allowMethods: ["GET", "POST", "PATCH", "DELETE"],
    }),
  );
  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: "Internal error" }, 500);
  });

  const day = (d: Date) => d.toISOString().slice(0, 10);
  const publicUser = (u: UserDoc) => ({ username: u.username, display_name: u.display_name, bio: u.bio, joined: day(u.created_at) });
  const me = (u: UserDoc) => ({
    ...publicUser(u), email: u.email, profile_visibility: u.profile_visibility, share_activity: u.share_activity,
    last_sync_at: u.last_sync_at ? u.last_sync_at.toISOString() : null,
  });
  const userByName = (username: string) => s.users.findOne({ username: username.toLowerCase() });

  const relation = async (viewer: number, owner: number): Promise<Relation> => {
    if (viewer === owner) return "self";
    if (await s.friends.findOne({ user_id: viewer, friend_id: owner })) return "friend";
    if (await s.requests.findOne({ from_id: viewer, to_id: owner })) return "outgoing";
    if (await s.requests.findOne({ from_id: owner, to_id: viewer })) return "incoming";
    return "none";
  };

  const newSession = async (userId: number) => {
    const token = randomBytes(32).toString("base64url");
    await s.sessions.insertOne({ _id: sha256(token), user_id: userId, created_at: new Date(), expires_at: new Date(Date.now() + SESSION_DAYS * 864e5) });
    return token;
  };

  const auth = async (c: Context<Env>, next: () => Promise<void>) => {
    const h = c.req.header("Authorization") ?? "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : "";
    const session = token ? await s.sessions.findOne({ _id: sha256(token), expires_at: { $gt: new Date() } }) : null;
    const user = session ? await s.users.findOne({ _id: session.user_id }) : null;
    if (!user) throw bad("Not signed in", 401);
    c.set("user", user);
    await next();
  };

  const body = async <T>(c: Context): Promise<T> => {
    try {
      return (await c.req.json()) as T;
    } catch {
      throw bad("Invalid JSON");
    }
  };
  const param = (c: Context, k: string) => c.req.param(k) ?? "";

  // ───────────── accounts ─────────────

  app.get("/health", (c) => c.json({ ok: true, service: "bookmarked-server", version: 2 }));

  app.post("/auth/signup", async (c) => {
    const b = await body<{ username?: string; display_name?: string; email?: string; password?: string }>(c);
    const ip = c.req.header("x-forwarded-for") ?? "local";
    if (!authLimiter.check(`signup:${ip}`)) throw bad("Too many attempts. Try again in a minute.", 429);
    const username = (b.username ?? "").trim().toLowerCase();
    const email = (b.email ?? "").trim().toLowerCase();
    const display = (b.display_name ?? "").trim() || username;
    if (!USERNAME.test(username)) throw bad("Username must be 3–20 characters: lowercase letters, numbers or _");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad("Enter a valid email address");
    if ((b.password ?? "").length < 10) throw bad("Password must be at least 10 characters");
    if (display.length > 60) throw bad("Display name is too long");
    if (await userByName(username)) throw bad("That username is taken", 409);
    if (await s.users.findOne({ email })) throw bad("An account with that email already exists", 409);
    const user: UserDoc = {
      _id: await s.next("users"), username, display_name: display, email, password_hash: hashPassword(b.password!),
      profile_visibility: "friends", share_activity: true, bio: null, created_at: new Date(), last_sync_at: null,
    };
    try {
      await s.users.insertOne(user);
    } catch (e) {
      if (isDup(e)) throw bad("That username or email is taken", 409);
      throw e;
    }
    return c.json({ token: await newSession(user._id), user: me(user) }, 201);
  });

  app.post("/auth/login", async (c) => {
    const b = await body<{ login?: string; password?: string }>(c);
    const login = (b.login ?? "").trim().toLowerCase();
    const ip = c.req.header("x-forwarded-for") ?? "local";
    if (!authLimiter.check(`login:${ip}:${login}`)) throw bad("Too many attempts. Try again in a minute.", 429);
    const user = await s.users.findOne({ $or: [{ username: login }, { email: login }] });
    if (!user || !verifyPassword(b.password ?? "", user.password_hash)) throw bad("Wrong username or password", 401);
    return c.json({ token: await newSession(user._id), user: me(user) });
  });

  app.post("/auth/logout", auth, async (c) => {
    await s.sessions.deleteOne({ _id: sha256((c.req.header("Authorization") ?? "").slice(7)) });
    return c.json({ ok: true });
  });

  app.get("/me", auth, (c) => c.json(me(c.get("user"))));

  app.patch("/me", auth, async (c) => {
    const u = c.get("user");
    const b = await body<{ display_name?: string; profile_visibility?: Vis; share_activity?: boolean; bio?: string | null }>(c);
    if (b.profile_visibility && !(b.profile_visibility in RANK)) throw bad("Invalid visibility");
    if (b.display_name !== undefined && (!b.display_name.trim() || b.display_name.length > 60)) throw bad("Invalid display name");
    const set: Partial<UserDoc> = {};
    if (b.display_name !== undefined) set.display_name = b.display_name.trim();
    if (b.profile_visibility) set.profile_visibility = b.profile_visibility;
    if (b.share_activity !== undefined) set.share_activity = !!b.share_activity;
    if (b.bio !== undefined) set.bio = b.bio?.slice(0, 500) ?? null;
    await s.users.updateOne({ _id: u._id }, { $set: set });
    return c.json(me((await s.users.findOne({ _id: u._id }))!));
  });

  app.delete("/me", auth, async (c) => {
    const u = c.get("user");
    const b = await body<{ password?: string }>(c);
    if (!verifyPassword(b.password ?? "", u.password_hash)) throw bad("Wrong password", 403);
    await deleteUserData(s, u._id);
    return c.json({ ok: true });
  });

  // ───────────── people & friends ─────────────

  app.get("/users/search", auth, async (c) => {
    const u = c.get("user");
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    if (q.length < 2) return c.json([]);
    const rows = await s.users
      .find({
        _id: { $ne: u._id },
        $or: [
          { username: q },
          { profile_visibility: { $ne: "private" }, $or: [{ username: { $regex: `^${escapeRe(q)}` } }, { display_name: { $regex: escapeRe(q), $options: "i" } }] },
        ],
      })
      .limit(40)
      .toArray();
    rows.sort((a, b) => Number(b.username === q) - Number(a.username === q) || a.username.localeCompare(b.username));
    return c.json(await Promise.all(rows.slice(0, 20).map(async (r) => ({ ...publicUser(r), relation: await relation(u._id, r._id) }))));
  });

  app.get("/friends", auth, async (c) => {
    const u = c.get("user");
    const links = await s.friends.find({ user_id: u._id }).toArray();
    const users = await s.users.find({ _id: { $in: links.map((l) => l.friend_id) } }).toArray();
    const since = new Map(links.map((l) => [l.friend_id, l.since]));
    const year = String(new Date().getFullYear());
    const out = await Promise.all(
      users.map(async (f) => ({
        ...publicUser(f),
        since: since.get(f._id)!.toISOString(),
        read_this_year: f.share_activity ? await s.books.countDocuments({ user_id: f._id, status: "read", finish_date: { $regex: `^${year}` } }) : null,
      })),
    );
    out.sort((a, b) => a.display_name.localeCompare(b.display_name, undefined, { sensitivity: "base" }));
    return c.json(out);
  });

  app.get("/friends/requests", auth, async (c) => {
    const u = c.get("user");
    const side = async (filter: object, key: "from_id" | "to_id") => {
      const reqs = await s.requests.find(filter).sort({ created_at: -1 }).toArray();
      const users = new Map((await s.users.find({ _id: { $in: reqs.map((r) => r[key]) } }).toArray()).map((x) => [x._id, x]));
      return reqs.filter((r) => users.has(r[key])).map((r) => ({ ...publicUser(users.get(r[key])!), at: r.created_at.toISOString() }));
    };
    return c.json({ incoming: await side({ to_id: u._id }, "from_id"), outgoing: await side({ from_id: u._id }, "to_id") });
  });

  const befriend = async (a: number, b: number) => {
    await s.requests.deleteMany({ $or: [{ from_id: a, to_id: b }, { from_id: b, to_id: a }] });
    const since = new Date();
    await s.friends.bulkWrite([
      { updateOne: { filter: { user_id: a, friend_id: b }, update: { $setOnInsert: { since } }, upsert: true } },
      { updateOne: { filter: { user_id: b, friend_id: a }, update: { $setOnInsert: { since } }, upsert: true } },
    ]);
  };

  app.post("/friends/requests", auth, async (c) => {
    const u = c.get("user");
    const b = await body<{ username?: string }>(c);
    const other = await userByName((b.username ?? "").trim());
    if (!other || other._id === u._id) throw bad("No such user", 404);
    const rel = await relation(u._id, other._id);
    if (rel === "friend") return c.json({ relation: "friend" });
    if (rel === "incoming") {
      await befriend(u._id, other._id); // they already asked: accepting is the natural outcome
      return c.json({ relation: "friend" });
    }
    await s.requests.updateOne({ from_id: u._id, to_id: other._id }, { $setOnInsert: { created_at: new Date() } }, { upsert: true });
    return c.json({ relation: "outgoing" }, 201);
  });

  app.post("/friends/requests/:username/accept", auth, async (c) => {
    const u = c.get("user");
    const other = await userByName(param(c, "username"));
    if (!other || !(await s.requests.findOne({ from_id: other._id, to_id: u._id }))) throw bad("No such request", 404);
    await befriend(u._id, other._id);
    return c.json({ relation: "friend" });
  });

  app.post("/friends/requests/:username/decline", auth, async (c) => {
    const u = c.get("user");
    const other = await userByName(param(c, "username"));
    if (other) await s.requests.deleteMany({ $or: [{ from_id: other._id, to_id: u._id }, { from_id: u._id, to_id: other._id }] });
    return c.json({ relation: "none" });
  });

  app.delete("/friends/:username", auth, async (c) => {
    const u = c.get("user");
    const other = await userByName(param(c, "username"));
    if (other) await s.friends.deleteMany({ $or: [{ user_id: u._id, friend_id: other._id }, { user_id: other._id, friend_id: u._id }] });
    return c.json({ relation: "none" });
  });

  // ───────────── sync (shared reading) ─────────────

  interface BookIn { book_key: string; title: string; author?: string | null; cover_id?: number | null; status: string; rating?: number | null; favourite?: boolean; start_date?: string | null; finish_date?: string | null; updated_at: string }
  interface ReviewIn { client_id: string; book_key: string; book_title: string; book_author?: string | null; cover_id?: number | null; title?: string | null; body: string; spoilers?: boolean; rating?: number | null; review_date: string; visibility: Vis; updated_at: string }
  interface ListIn { client_id: string; name: string; description?: string | null; ranked?: boolean; visibility: Vis; items: ListDoc["items"]; updated_at: string }
  interface SyncIn { books?: BookIn[]; reviews?: ReviewIn[]; lists?: ListIn[]; present?: { books?: string[]; reviews?: string[]; lists?: string[] } }
  const validRating = (r: unknown) => r == null || (typeof r === "number" && r >= 0.5 && r <= 5 && Math.round(r * 2) === r * 2);
  const chunks = <T,>(xs: T[], n = 1000) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

  /**
   * Idempotent snapshot sync: upserts what the client shares, removes what it
   * no longer shares (via `present`), and derives activity events from changes.
   * An account's first sync creates one "joined" event instead of a flood.
   */
  app.post("/sync", auth, async (c) => {
    const u = c.get("user");
    const b = await body<SyncIn>(c);
    const books = b.books ?? [];
    const reviews = b.reviews ?? [];
    const lists = b.lists ?? [];
    if (books.length > 50_000 || reviews.length > 20_000 || lists.length > 2_000) throw bad("Payload too large");
    for (const x of books) if (!x.book_key || !x.title || !STATUSES.has(x.status) || !validRating(x.rating)) throw bad(`Invalid book ${x.book_key ?? ""}`);
    for (const r of reviews) {
      if (!r.client_id || !r.book_key || typeof r.body !== "string" || r.body.length > 50_000 || !validRating(r.rating)) throw bad("Invalid review");
      if (r.visibility === "private") throw bad("Private reviews are never uploaded");
    }
    for (const l of lists) {
      if (!l.client_id || !l.name || !Array.isArray(l.items) || l.items.length > 5_000) throw bad("Invalid list");
      if (l.visibility === "private") throw bad("Private lists are never uploaded");
    }

    const first = !u.last_sync_at && !(await s.books.findOne({ user_id: u._id }));
    const pending: Omit<EventDoc, "_id">[] = [];
    const event = (kind: string, x: Partial<Omit<EventDoc, "_id" | "user_id" | "kind" | "created_at">>) => {
      if (first) return;
      pending.push({
        user_id: u._id, kind, book_key: x.book_key ?? null, title: x.title ?? null, author: x.author ?? null, cover_id: x.cover_id ?? null,
        rating: x.rating ?? null, ref_id: x.ref_id ?? null, visibility: x.visibility ?? "public", detail: x.detail ?? null, created_at: new Date(),
      });
    };

    // Books
    const prev = new Map<string, BookDoc>();
    for (const ch of chunks(books.map((x) => x.book_key))) for (const d of await s.books.find({ user_id: u._id, book_key: { $in: ch } }).toArray()) prev.set(d.book_key, d);
    const bookOps: AnyBulkWriteOperation<BookDoc>[] = [];
    for (const x of books) {
      const doc: BookDoc = {
        user_id: u._id, book_key: x.book_key, title: x.title.slice(0, 500), author: x.author?.slice(0, 300) ?? null, cover_id: x.cover_id ?? null,
        status: x.status, rating: x.rating ?? null, favourite: !!x.favourite, start_date: x.start_date ?? null, finish_date: x.finish_date ?? null, updated_at: x.updated_at,
      };
      bookOps.push({ replaceOne: { filter: { user_id: u._id, book_key: x.book_key }, replacement: doc, upsert: true } });
      const p = prev.get(x.book_key);
      const ref = { book_key: x.book_key, title: x.title, author: x.author ?? null, cover_id: x.cover_id ?? null, rating: x.rating ?? null };
      let finished = false;
      if (!p || p.status !== x.status) {
        if (x.status === "reading") event("started", ref);
        else if (x.status === "read") (event("finished", ref), (finished = true));
        else if (x.status === "dnf") event("abandoned", ref);
      } else if (x.status === "read" && x.finish_date && p.finish_date !== x.finish_date) {
        event("finished", ref);
        finished = true;
      }
      if (!finished && p && x.rating != null && p.rating !== x.rating) event("rated", ref);
    }
    for (const ch of chunks(bookOps)) await s.books.bulkWrite(ch, { ordered: false });

    // Reviews
    const known = new Set((await s.reviews.find({ user_id: u._id, client_id: { $in: reviews.map((r) => r.client_id) } }, { projection: { client_id: 1 } }).toArray()).map((r) => r.client_id));
    const reviewOps: AnyBulkWriteOperation<ReviewDoc>[] = reviews.map((r) => ({
      replaceOne: {
        filter: { user_id: u._id, client_id: r.client_id },
        upsert: true,
        replacement: {
          user_id: u._id, client_id: r.client_id, book_key: r.book_key, book_title: r.book_title, book_author: r.book_author ?? null, cover_id: r.cover_id ?? null,
          title: r.title ?? null, body: r.body, spoilers: !!r.spoilers, rating: r.rating ?? null, review_date: r.review_date,
          visibility: r.visibility as Exclude<Vis, "private">, updated_at: r.updated_at,
        },
      },
    }));
    for (const ch of chunks(reviewOps)) await s.reviews.bulkWrite(ch, { ordered: false });
    for (const r of reviews) {
      if (!known.has(r.client_id)) event("reviewed", { book_key: r.book_key, title: r.book_title, author: r.book_author ?? null, cover_id: r.cover_id ?? null, rating: r.rating ?? null, ref_id: r.client_id, visibility: r.visibility as Exclude<Vis, "private"> });
      else await s.events.updateMany({ user_id: u._id, ref_id: r.client_id, kind: "reviewed" }, { $set: { visibility: r.visibility as Exclude<Vis, "private"> } });
    }

    // Lists
    const knownLists = new Set((await s.lists.find({ user_id: u._id, client_id: { $in: lists.map((l) => l.client_id) } }, { projection: { client_id: 1 } }).toArray()).map((l) => l.client_id));
    for (const l of lists) {
      await s.lists.replaceOne(
        { user_id: u._id, client_id: l.client_id },
        { user_id: u._id, client_id: l.client_id, name: l.name.slice(0, 200), description: l.description?.slice(0, 2000) ?? null, ranked: l.ranked !== false, visibility: l.visibility as Exclude<Vis, "private">, items: l.items, updated_at: l.updated_at },
        { upsert: true },
      );
      if (!knownLists.has(l.client_id)) event("listed", { ref_id: l.client_id, title: l.name, cover_id: l.items[0]?.cover_id ?? null, visibility: l.visibility as Exclude<Vis, "private">, detail: String(l.items.length) });
      else await s.events.updateMany({ user_id: u._id, ref_id: l.client_id, kind: "listed" }, { $set: { visibility: l.visibility as Exclude<Vis, "private">, title: l.name } });
    }

    // Removals: what the client no longer shares disappears, with its events.
    if (b.present?.books) {
      const keep = new Set(b.present.books);
      const gone = (await s.books.find({ user_id: u._id }, { projection: { book_key: 1 } }).toArray()).map((d) => d.book_key).filter((k) => !keep.has(k));
      for (const ch of chunks(gone)) {
        await s.books.deleteMany({ user_id: u._id, book_key: { $in: ch } });
        await s.events.deleteMany({ user_id: u._id, book_key: { $in: ch }, kind: { $in: ["started", "finished", "rated", "abandoned"] } });
      }
    }
    if (b.present?.reviews) {
      const keep = new Set(b.present.reviews);
      const gone = (await s.reviews.find({ user_id: u._id }, { projection: { client_id: 1 } }).toArray()).map((d) => d.client_id).filter((k) => !keep.has(k));
      if (gone.length) {
        await s.reviews.deleteMany({ user_id: u._id, client_id: { $in: gone } });
        await s.events.deleteMany({ user_id: u._id, kind: "reviewed", ref_id: { $in: gone } });
      }
    }
    if (b.present?.lists) {
      const keep = new Set(b.present.lists);
      const gone = (await s.lists.find({ user_id: u._id }, { projection: { client_id: 1 } }).toArray()).map((d) => d.client_id).filter((k) => !keep.has(k));
      if (gone.length) {
        await s.lists.deleteMany({ user_id: u._id, client_id: { $in: gone } });
        await s.events.deleteMany({ user_id: u._id, kind: "listed", ref_id: { $in: gone } });
      }
    }

    if (first && (books.length || reviews.length)) {
      pending.length = 0;
      pending.push({
        user_id: u._id, kind: "joined", book_key: null, title: null, author: null, cover_id: null, rating: null, ref_id: null, visibility: "public",
        detail: JSON.stringify({ books: books.length, read: books.filter((x) => x.status === "read").length }), created_at: new Date(),
      });
    }
    if (pending.length) {
      const start = await s.next("events", pending.length);
      await s.events.insertMany(pending.map((e, i) => ({ ...e, _id: start + i })));
    }
    await s.users.updateOne({ _id: u._id }, { $set: { last_sync_at: new Date() } });
    return c.json({ books: books.length, reviews: reviews.length, lists: lists.length, events: pending.length, first });
  });

  // ───────────── reading other people (privacy-checked) ─────────────

  const visibleEvent = (e: EventDoc, owner: UserDoc, rel: Relation) => {
    const bookKind = ["started", "finished", "rated", "abandoned", "joined"].includes(e.kind);
    if (rel !== "self" && bookKind && !owner.share_activity) return false;
    return canSee(e.visibility, owner.profile_visibility, rel);
  };
  const eventOut = (e: EventDoc, owner: UserDoc) => ({
    id: e._id, kind: e.kind, book_key: e.book_key, title: e.title, author: e.author, cover_id: e.cover_id, rating: e.rating, ref_id: e.ref_id,
    detail: e.detail ? (e.kind === "joined" ? JSON.parse(e.detail) : e.detail) : null, at: e.created_at.toISOString(),
    user: { username: owner.username, display_name: owner.display_name },
  });
  const page = (out: ReturnType<typeof eventOut>[]) => ({ events: out, next: out.length === 40 ? out[out.length - 1].id : null });

  app.get("/feed", auth, async (c) => {
    const u = c.get("user");
    const before = Number(c.req.query("before") ?? 0) || Number.MAX_SAFE_INTEGER;
    const friendIds = (await s.friends.find({ user_id: u._id }).toArray()).map((f) => f.friend_id);
    const owners = new Map((await s.users.find({ _id: { $in: friendIds } }).toArray()).map((x) => [x._id, x]));
    const rows = await s.events.find({ user_id: { $in: friendIds }, _id: { $lt: before } }).sort({ _id: -1 }).limit(120).toArray();
    return c.json(page(rows.filter((e) => owners.has(e.user_id) && visibleEvent(e, owners.get(e.user_id)!, "friend")).slice(0, 40).map((e) => eventOut(e, owners.get(e.user_id)!))));
  });

  const owner = async (c: Context<Env>) => {
    const o = await userByName(param(c, "username"));
    if (!o) throw bad("No such user", 404);
    return o;
  };

  app.get("/users/:username", auth, async (c) => {
    const viewer = c.get("user");
    const o = await owner(c);
    const rel = await relation(viewer._id, o._id);
    const visible = canSee("public", o.profile_visibility, rel);
    const base = { ...publicUser(o), relation: rel, profile_visibility: o.profile_visibility, visible };
    if (!visible) return c.json(base);
    const activity = o.share_activity || rel === "self";
    const year = String(new Date().getFullYear());
    const count = (f: object) => s.books.countDocuments({ user_id: o._id, ...f });
    const counts = activity
      ? {
          read: await count({ status: "read" }),
          read_year: await count({ status: "read", finish_date: { $regex: `^${year}` } }),
          reading: await count({ status: "reading" }),
          want: await count({ status: "want_to_read" }),
          reviews: await s.reviews.countDocuments({ user_id: o._id }),
        }
      : null;
    const list = async (f: object, sort: Record<string, 1 | -1>, limit: number) =>
      activity ? await s.books.find({ user_id: o._id, ...f }, { projection: { _id: 0, user_id: 0, start_date: 0, updated_at: 0 } }).sort(sort).limit(limit).toArray() : [];
    return c.json({
      ...base,
      counts,
      reading: await list({ status: "reading" }, { updated_at: -1 }, 6),
      favourites: await list({ favourite: true }, { rating: -1, finish_date: -1 }, 12),
      recent: await list({ status: "read" }, { finish_date: -1, updated_at: -1 }, 18),
    });
  });

  app.get("/users/:username/activity", auth, async (c) => {
    const viewer = c.get("user");
    const o = await owner(c);
    const rel = await relation(viewer._id, o._id);
    const before = Number(c.req.query("before") ?? 0) || Number.MAX_SAFE_INTEGER;
    const rows = await s.events.find({ user_id: o._id, _id: { $lt: before } }).sort({ _id: -1 }).limit(120).toArray();
    return c.json(page(rows.filter((e) => visibleEvent(e, o, rel)).slice(0, 40).map((e) => eventOut(e, o))));
  });

  app.get("/users/:username/reviews", auth, async (c) => {
    const viewer = c.get("user");
    const o = await owner(c);
    const rel = await relation(viewer._id, o._id);
    const rows = await s.reviews.find({ user_id: o._id }, { projection: { _id: 0, user_id: 0 } }).sort({ review_date: -1, updated_at: -1 }).limit(200).toArray();
    return c.json(rows.filter((r) => canSee(r.visibility, o.profile_visibility, rel)));
  });

  app.get("/users/:username/lists", auth, async (c) => {
    const viewer = c.get("user");
    const o = await owner(c);
    const rel = await relation(viewer._id, o._id);
    const rows = await s.lists.find({ user_id: o._id }, { projection: { _id: 0, user_id: 0 } }).sort({ updated_at: -1 }).toArray();
    return c.json(rows.filter((l) => canSee(l.visibility, o.profile_visibility, rel)));
  });

  /** Friends' takes on one book: status, rating and any review the viewer may see. */
  app.get("/books/:key/friends", auth, async (c) => {
    const u = c.get("user");
    const key = param(c, "key");
    const friendIds = (await s.friends.find({ user_id: u._id }).toArray()).map((f) => f.friend_id);
    const books = await s.books.find({ user_id: { $in: friendIds }, book_key: key }).sort({ updated_at: -1 }).toArray();
    const users = new Map((await s.users.find({ _id: { $in: books.map((x) => x.user_id) } }).toArray()).map((x) => [x._id, x]));
    const out = [];
    for (const bk of books) {
      const f = users.get(bk.user_id);
      if (!f || !f.share_activity || !canSee("public", f.profile_visibility, "friend")) continue;
      const review = await s.reviews.find({ user_id: f._id, book_key: key }).sort({ review_date: -1 }).limit(1).next();
      out.push({
        user: { username: f.username, display_name: f.display_name },
        status: bk.status, rating: bk.rating, finish_date: bk.finish_date, favourite: !!bk.favourite,
        review: review && canSee(review.visibility, f.profile_visibility, "friend") ? { title: review.title, body: review.body, spoilers: !!review.spoilers, review_date: review.review_date } : null,
      });
    }
    return c.json(out);
  });

  // ───────────── library vault (owner-only) ─────────────

  const VAULT_TABLES = new Set([
    "personal_books", "reads", "personal_ratings", "personal_reviews", "reading_sessions", "personal_notes",
    "shelves", "shelf_books", "custom_lists", "custom_list_items", "reading_goals",
  ]);
  interface VaultChange { tbl: string; uid: string; updated_at: string; deleted?: boolean; data?: Record<string, unknown> | null }

  /** Push changes; per row the newest updated_at wins (last-writer-wins). */
  app.post("/vault/push", auth, async (c) => {
    const u = c.get("user");
    const b = await body<{ changes?: VaultChange[] }>(c);
    const changes = b.changes ?? [];
    if (changes.length > 20_000) throw bad("Too many changes in one push");
    for (const ch of changes) {
      if (!VAULT_TABLES.has(ch.tbl) || !ch.uid || typeof ch.uid !== "string" || ch.uid.length > 600 || !ch.updated_at) throw bad("Invalid change");
      if (!ch.deleted && (typeof ch.data !== "object" || ch.data === null)) throw bad("Change without data");
      if (ch.data && JSON.stringify(ch.data).length > 200_000) throw bad("Row too large");
    }
    const existing = new Map<string, string>();
    for (const ch of chunks(changes.map((x) => x.uid))) {
      for (const d of await s.vault.find({ user_id: u._id, uid: { $in: ch } }, { projection: { tbl: 1, uid: 1, updated_at: 1 } }).toArray()) existing.set(`${d.tbl}\u0000${d.uid}`, d.updated_at);
    }
    const accepted = changes.filter((ch) => {
      const prev = existing.get(`${ch.tbl}\u0000${ch.uid}`);
      return !prev || prev <= ch.updated_at;
    });
    let cursor = 0;
    if (accepted.length) {
      const start = await s.next(`vault:${u._id}`, accepted.length);
      const ops: AnyBulkWriteOperation<VaultDoc>[] = accepted.map((ch, i) => ({
        replaceOne: {
          filter: { user_id: u._id, tbl: ch.tbl, uid: ch.uid },
          replacement: { user_id: u._id, tbl: ch.tbl, uid: ch.uid, data: ch.deleted ? null : ch.data!, updated_at: ch.updated_at, deleted: !!ch.deleted, seq: start + i },
          upsert: true,
        },
      }));
      for (const ch of chunks(ops)) await s.vault.bulkWrite(ch, { ordered: true });
      cursor = start + accepted.length - 1;
    }
    return c.json({ accepted: accepted.length, stale: changes.length - accepted.length, cursor });
  });

  /** Everything changed since `since`, in order. */
  app.get("/vault/pull", auth, async (c) => {
    const u = c.get("user");
    const since = Number(c.req.query("since") ?? 0) || 0;
    const limit = Math.min(10_000, Number(c.req.query("limit") ?? 5000) || 5000);
    const rows = await s.vault.find({ user_id: u._id, seq: { $gt: since } }).sort({ seq: 1 }).limit(limit + 1).toArray();
    const more = rows.length > limit;
    const pageRows = rows.slice(0, limit);
    return c.json({
      changes: pageRows.map((r) => ({ tbl: r.tbl, uid: r.uid, updated_at: r.updated_at, deleted: r.deleted, data: r.data })),
      cursor: pageRows.length ? pageRows[pageRows.length - 1].seq : since,
      more,
    });
  });

  app.delete("/vault", auth, async (c) => {
    await s.vault.deleteMany({ user_id: c.get("user")._id });
    return c.json({ ok: true });
  });

  return app;
}
