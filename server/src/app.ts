import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { tx } from "./db.ts";

type Vis = "private" | "friends" | "public";
type Relation = "self" | "friend" | "outgoing" | "incoming" | "none";
interface User {
  id: number;
  username: string;
  display_name: string;
  email: string;
  profile_visibility: Vis;
  share_activity: number;
  bio: string | null;
  created_at: string;
  last_sync_at: string | null;
}
type Env = { Variables: { user: User } };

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

// ───────────── rate limiting (auth) ─────────────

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

// ───────────── privacy ─────────────

/** Effective visibility is the stricter of the item's and the owner's profile. */
export function canSee(item: Vis, profile: Vis, relation: Relation): boolean {
  if (relation === "self") return true;
  const eff = Math.min(RANK[item], RANK[profile]);
  return eff === 2 || (eff === 1 && relation === "friend");
}

const bad = (msg: string, status: 400 | 401 | 403 | 404 | 409 | 429 = 400) => new HTTPException(status, { message: msg });

export interface AppOptions {
  /** Origins allowed by CORS (the desktop app uses tauri://localhost). */
  origins?: string[];
}

export function createApp(db: DatabaseSync, opts: AppOptions = {}) {
  const app = new Hono<Env>();
  const authLimiter = new Limiter(10, 60_000);

  app.use("*", cors({ origin: opts.origins ?? ["tauri://localhost", "http://tauri.localhost", "http://localhost:1420"], allowHeaders: ["Authorization", "Content-Type"], allowMethods: ["GET", "POST", "PATCH", "DELETE"] }));
  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: "Internal error" }, 500);
  });

  const q1 = <T>(sql: string, ...p: (string | number | null)[]) => db.prepare(sql).get(...p) as T | undefined;
  const qa = <T>(sql: string, ...p: (string | number | null)[]) => db.prepare(sql).all(...p) as T[];
  const run = (sql: string, ...p: (string | number | null)[]) => db.prepare(sql).run(...p);

  const userByName = (username: string) => q1<User>(`SELECT * FROM users WHERE username = ?`, username);
  const relation = (viewer: number, owner: number): Relation => {
    if (viewer === owner) return "self";
    if (q1(`SELECT 1 FROM friends WHERE user_id = ? AND friend_id = ?`, viewer, owner)) return "friend";
    if (q1(`SELECT 1 FROM friend_requests WHERE from_id = ? AND to_id = ?`, viewer, owner)) return "outgoing";
    if (q1(`SELECT 1 FROM friend_requests WHERE from_id = ? AND to_id = ?`, owner, viewer)) return "incoming";
    return "none";
  };
  const publicUser = (u: User) => ({ username: u.username, display_name: u.display_name, bio: u.bio, joined: u.created_at.slice(0, 10) });

  const newSession = (userId: number) => {
    const token = randomBytes(32).toString("base64url");
    const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString().replace("T", " ").slice(0, 19);
    run(`INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)`, sha256(token), userId, expires);
    return token;
  };

  const me = (u: User) => ({ ...publicUser(u), email: u.email, profile_visibility: u.profile_visibility, share_activity: !!u.share_activity, last_sync_at: u.last_sync_at });

  const auth = async (c: Context<Env>, next: () => Promise<void>) => {
    const h = c.req.header("Authorization") ?? "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : "";
    const row = token
      ? q1<User>(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > datetime('now')`, sha256(token))
      : undefined;
    if (!row) throw bad("Not signed in", 401);
    c.set("user", row);
    await next();
  };

  const body = async <T>(c: Context): Promise<T> => {
    try {
      return (await c.req.json()) as T;
    } catch {
      throw bad("Invalid JSON");
    }
  };

  // ───────────── accounts ─────────────

  app.get("/health", (c) => c.json({ ok: true, service: "bookmarked-server", version: 1 }));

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
    if (userByName(username)) throw bad("That username is taken", 409);
    if (q1(`SELECT 1 FROM users WHERE email = ?`, email)) throw bad("An account with that email already exists", 409);
    const r = run(`INSERT INTO users(username, display_name, email, password_hash) VALUES (?, ?, ?, ?)`, username, display, email, hashPassword(b.password!));
    const user = q1<User>(`SELECT * FROM users WHERE id = ?`, Number(r.lastInsertRowid))!;
    return c.json({ token: newSession(user.id), user: me(user) }, 201);
  });

  app.post("/auth/login", async (c) => {
    const b = await body<{ login?: string; password?: string }>(c);
    const login = (b.login ?? "").trim().toLowerCase();
    const ip = c.req.header("x-forwarded-for") ?? "local";
    if (!authLimiter.check(`login:${ip}:${login}`)) throw bad("Too many attempts. Try again in a minute.", 429);
    const user = q1<User & { password_hash: string }>(`SELECT * FROM users WHERE username = ? OR email = ?`, login, login);
    if (!user || !verifyPassword(b.password ?? "", user.password_hash)) throw bad("Wrong username or password", 401);
    return c.json({ token: newSession(user.id), user: me(user) });
  });

  app.post("/auth/logout", auth, (c) => {
    const token = (c.req.header("Authorization") ?? "").slice(7);
    run(`DELETE FROM sessions WHERE token_hash = ?`, sha256(token));
    return c.json({ ok: true });
  });

  app.get("/me", auth, (c) => c.json(me(c.get("user"))));

  app.patch("/me", auth, async (c) => {
    const u = c.get("user");
    const b = await body<{ display_name?: string; profile_visibility?: Vis; share_activity?: boolean; bio?: string | null }>(c);
    if (b.profile_visibility && !(b.profile_visibility in RANK)) throw bad("Invalid visibility");
    if (b.display_name !== undefined && (!b.display_name.trim() || b.display_name.length > 60)) throw bad("Invalid display name");
    run(
      `UPDATE users SET display_name = coalesce(?, display_name), profile_visibility = coalesce(?, profile_visibility),
         share_activity = coalesce(?, share_activity), bio = CASE WHEN ? THEN ? ELSE bio END WHERE id = ?`,
      b.display_name?.trim() ?? null,
      b.profile_visibility ?? null,
      b.share_activity === undefined ? null : b.share_activity ? 1 : 0,
      b.bio !== undefined ? 1 : 0,
      b.bio?.slice(0, 500) ?? null,
      u.id,
    );
    return c.json(me(q1<User>(`SELECT * FROM users WHERE id = ?`, u.id)!));
  });

  /** Deletes the account and everything stored for it. Requires the password. */
  app.delete("/me", auth, async (c) => {
    const u = c.get("user");
    const b = await body<{ password?: string }>(c);
    const row = q1<{ password_hash: string }>(`SELECT password_hash FROM users WHERE id = ?`, u.id)!;
    if (!verifyPassword(b.password ?? "", row.password_hash)) throw bad("Wrong password", 403);
    run(`DELETE FROM users WHERE id = ?`, u.id); // cascades to every table
    return c.json({ ok: true });
  });

  // ───────────── people & friends ─────────────

  app.get("/users/search", auth, (c) => {
    const u = c.get("user");
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    if (q.length < 2) return c.json([]);
    const rows = qa<User>(
      `SELECT * FROM users WHERE id != ? AND (
         username = ? OR (profile_visibility != 'private' AND (username LIKE ? OR lower(display_name) LIKE ?)))
       ORDER BY username = ? DESC, username LIMIT 20`,
      u.id, q, `${q}%`, `%${q}%`, q,
    );
    return c.json(rows.map((r) => ({ ...publicUser(r), relation: relation(u.id, r.id) })));
  });

  app.get("/friends", auth, (c) => {
    const u = c.get("user");
    const rows = qa<User & { since: string; read_this_year: number }>(
      `SELECT u.*, f.since, (SELECT count(*) FROM books b WHERE b.user_id = u.id AND b.status = 'read' AND substr(b.finish_date, 1, 4) = strftime('%Y','now')) AS read_this_year
       FROM friends f JOIN users u ON u.id = f.friend_id WHERE f.user_id = ? ORDER BY u.display_name COLLATE NOCASE`,
      u.id,
    );
    return c.json(rows.map((r) => ({ ...publicUser(r), since: r.since, read_this_year: r.share_activity ? r.read_this_year : null })));
  });

  app.get("/friends/requests", auth, (c) => {
    const u = c.get("user");
    const incoming = qa<User & { at: string }>(`SELECT u.*, r.created_at AS at FROM friend_requests r JOIN users u ON u.id = r.from_id WHERE r.to_id = ? ORDER BY r.created_at DESC`, u.id);
    const outgoing = qa<User & { at: string }>(`SELECT u.*, r.created_at AS at FROM friend_requests r JOIN users u ON u.id = r.to_id WHERE r.from_id = ? ORDER BY r.created_at DESC`, u.id);
    return c.json({ incoming: incoming.map((r) => ({ ...publicUser(r), at: r.at })), outgoing: outgoing.map((r) => ({ ...publicUser(r), at: r.at })) });
  });

  app.post("/friends/requests", auth, async (c) => {
    const u = c.get("user");
    const b = await body<{ username?: string }>(c);
    const other = userByName((b.username ?? "").trim().toLowerCase());
    if (!other || other.id === u.id) throw bad("No such user", 404);
    const rel = relation(u.id, other.id);
    if (rel === "friend") return c.json({ relation: "friend" });
    if (rel === "incoming") {
      // They already asked: accepting is the natural outcome.
      tx(db, () => {
        run(`DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?`, other.id, u.id);
        run(`INSERT OR IGNORE INTO friends(user_id, friend_id) VALUES (?, ?), (?, ?)`, u.id, other.id, other.id, u.id);
      });
      return c.json({ relation: "friend" });
    }
    run(`INSERT OR IGNORE INTO friend_requests(from_id, to_id) VALUES (?, ?)`, u.id, other.id);
    return c.json({ relation: "outgoing" }, 201);
  });

  app.post("/friends/requests/:username/accept", auth, (c) => {
    const u = c.get("user");
    const other = userByName((c.req.param("username") ?? ""));
    if (!other || !q1(`SELECT 1 FROM friend_requests WHERE from_id = ? AND to_id = ?`, other.id, u.id)) throw bad("No such request", 404);
    tx(db, () => {
      run(`DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)`, other.id, u.id, u.id, other.id);
      run(`INSERT OR IGNORE INTO friends(user_id, friend_id) VALUES (?, ?), (?, ?)`, u.id, other.id, other.id, u.id);
    });
    return c.json({ relation: "friend" });
  });

  app.post("/friends/requests/:username/decline", auth, (c) => {
    const u = c.get("user");
    const other = userByName((c.req.param("username") ?? ""));
    if (other) run(`DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)`, other.id, u.id, u.id, other.id);
    return c.json({ relation: "none" });
  });

  app.delete("/friends/:username", auth, (c) => {
    const u = c.get("user");
    const other = userByName((c.req.param("username") ?? ""));
    if (other) run(`DELETE FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)`, u.id, other.id, other.id, u.id);
    return c.json({ relation: "none" });
  });

  // ───────────── sync ─────────────

  interface BookIn { book_key: string; title: string; author?: string | null; cover_id?: number | null; status: string; rating?: number | null; favourite?: boolean; start_date?: string | null; finish_date?: string | null; updated_at: string }
  interface ReviewIn { client_id: string; book_key: string; book_title: string; book_author?: string | null; cover_id?: number | null; title?: string | null; body: string; spoilers?: boolean; rating?: number | null; review_date: string; visibility: Vis; updated_at: string }
  interface ListIn { client_id: string; name: string; description?: string | null; ranked?: boolean; visibility: Vis; items: { book_key: string; title: string; author?: string | null; cover_id?: number | null; note?: string | null }[]; updated_at: string }
  interface SyncIn { books?: BookIn[]; reviews?: ReviewIn[]; lists?: ListIn[]; present?: { books?: string[]; reviews?: string[]; lists?: string[] } }

  const validRating = (r: unknown) => r == null || (typeof r === "number" && r >= 0.5 && r <= 5 && Math.round(r * 2) === r * 2);

  /**
   * Idempotent snapshot sync. Upserts what the client shares, removes what it
   * no longer shares (via `present`), and derives activity events from changes.
   * The first sync of an account creates a single "joined" event instead of
   * flooding friends' feeds with an entire back catalogue.
   */
  app.post("/sync", auth, async (c) => {
    const u = c.get("user");
    const b = await body<SyncIn>(c);
    const books = b.books ?? [];
    const reviews = b.reviews ?? [];
    const lists = b.lists ?? [];
    if (books.length > 50_000 || reviews.length > 20_000 || lists.length > 2_000) throw bad("Payload too large");
    for (const x of books) {
      if (!x.book_key || !x.title || !STATUSES.has(x.status) || !validRating(x.rating)) throw bad(`Invalid book ${x.book_key ?? ""}`);
    }
    for (const r of reviews) {
      if (!r.client_id || !r.book_key || typeof r.body !== "string" || r.body.length > 50_000 || !validRating(r.rating)) throw bad("Invalid review");
      if (r.visibility === "private") throw bad("Private reviews are never uploaded");
    }
    for (const l of lists) {
      if (!l.client_id || !l.name || !Array.isArray(l.items) || l.items.length > 5_000) throw bad("Invalid list");
      if (l.visibility === "private") throw bad("Private lists are never uploaded");
    }

    const result = tx(db, () => {
      const first = !u.last_sync_at && !q1(`SELECT 1 FROM books WHERE user_id = ?`, u.id);
      let events = 0;
      const event = (kind: string, x: { book_key?: string | null; title?: string | null; author?: string | null; cover_id?: number | null; rating?: number | null; ref_id?: string | null; visibility?: Vis; detail?: string }) => {
        if (first) return;
        run(
          `INSERT INTO events(user_id, kind, book_key, title, author, cover_id, rating, ref_id, visibility, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          u.id, kind, x.book_key ?? null, x.title ?? null, x.author ?? null, x.cover_id ?? null, x.rating ?? null, x.ref_id ?? null, x.visibility ?? "public", x.detail ?? null,
        );
        events++;
      };

      const prevBook = db.prepare(`SELECT status, rating, finish_date FROM books WHERE user_id = ? AND book_key = ?`);
      const upBook = db.prepare(
        `INSERT INTO books(user_id, book_key, title, author, cover_id, status, rating, favourite, start_date, finish_date, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, book_key) DO UPDATE SET title=excluded.title, author=excluded.author, cover_id=excluded.cover_id,
           status=excluded.status, rating=excluded.rating, favourite=excluded.favourite, start_date=excluded.start_date,
           finish_date=excluded.finish_date, updated_at=excluded.updated_at`,
      );
      for (const x of books) {
        const prev = prevBook.get(u.id, x.book_key) as { status: string; rating: number | null; finish_date: string | null } | undefined;
        upBook.run(u.id, x.book_key, x.title.slice(0, 500), x.author?.slice(0, 300) ?? null, x.cover_id ?? null, x.status, x.rating ?? null, x.favourite ? 1 : 0, x.start_date ?? null, x.finish_date ?? null, x.updated_at);
        const ref = { book_key: x.book_key, title: x.title, author: x.author, cover_id: x.cover_id, rating: x.rating ?? null };
        let finished = false;
        if (!prev || prev.status !== x.status) {
          if (x.status === "reading") event("started", ref);
          else if (x.status === "read") (event("finished", ref), (finished = true));
          else if (x.status === "dnf") event("abandoned", ref);
        } else if (x.status === "read" && x.finish_date && prev.finish_date !== x.finish_date) {
          event("finished", ref);
          finished = true;
        }
        if (!finished && prev && x.rating != null && prev.rating !== x.rating) event("rated", ref);
      }

      const prevReview = db.prepare(`SELECT 1 FROM reviews WHERE user_id = ? AND client_id = ?`);
      const upReview = db.prepare(
        `INSERT INTO reviews(user_id, client_id, book_key, book_title, book_author, cover_id, title, body, spoilers, rating, review_date, visibility, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, client_id) DO UPDATE SET book_key=excluded.book_key, book_title=excluded.book_title, book_author=excluded.book_author,
           cover_id=excluded.cover_id, title=excluded.title, body=excluded.body, spoilers=excluded.spoilers, rating=excluded.rating,
           review_date=excluded.review_date, visibility=excluded.visibility, updated_at=excluded.updated_at`,
      );
      for (const r of reviews) {
        const isNew = !prevReview.get(u.id, r.client_id);
        upReview.run(u.id, r.client_id, r.book_key, r.book_title, r.book_author ?? null, r.cover_id ?? null, r.title ?? null, r.body, r.spoilers ? 1 : 0, r.rating ?? null, r.review_date, r.visibility, r.updated_at);
        if (isNew) event("reviewed", { book_key: r.book_key, title: r.book_title, author: r.book_author, cover_id: r.cover_id, rating: r.rating, ref_id: r.client_id, visibility: r.visibility });
        else run(`UPDATE events SET visibility = ? WHERE user_id = ? AND ref_id = ? AND kind = 'reviewed'`, r.visibility, u.id, r.client_id);
      }

      const prevList = db.prepare(`SELECT 1 FROM lists WHERE user_id = ? AND client_id = ?`);
      const upList = db.prepare(
        `INSERT INTO lists(user_id, client_id, name, description, ranked, visibility, items, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, client_id) DO UPDATE SET name=excluded.name, description=excluded.description, ranked=excluded.ranked,
           visibility=excluded.visibility, items=excluded.items, updated_at=excluded.updated_at`,
      );
      for (const l of lists) {
        const isNew = !prevList.get(u.id, l.client_id);
        upList.run(u.id, l.client_id, l.name.slice(0, 200), l.description?.slice(0, 2000) ?? null, l.ranked === false ? 0 : 1, l.visibility, JSON.stringify(l.items), l.updated_at);
        const lead = l.items[0];
        if (isNew) event("listed", { ref_id: l.client_id, title: l.name, cover_id: lead?.cover_id, visibility: l.visibility, detail: String(l.items.length) });
        else run(`UPDATE events SET visibility = ?, title = ? WHERE user_id = ? AND ref_id = ? AND kind = 'listed'`, l.visibility, l.name, u.id, l.client_id);
      }

      // Removals: anything the client no longer shares disappears, with its events.
      const prune = (table: string, keyCol: string, keys: string[] | undefined, eventKind?: string) => {
        if (!keys) return;
        const keep = new Set(keys);
        const have = qa<{ k: string }>(`SELECT ${keyCol} AS k FROM ${table} WHERE user_id = ?`, u.id);
        for (const { k } of have) {
          if (keep.has(k)) continue;
          run(`DELETE FROM ${table} WHERE user_id = ? AND ${keyCol} = ?`, u.id, k);
          if (eventKind) run(`DELETE FROM events WHERE user_id = ? AND kind = ? AND ref_id = ?`, u.id, eventKind, k);
          else run(`DELETE FROM events WHERE user_id = ? AND book_key = ? AND kind IN ('started','finished','rated','abandoned')`, u.id, k);
        }
      };
      prune("books", "book_key", b.present?.books);
      prune("reviews", "client_id", b.present?.reviews, "reviewed");
      prune("lists", "client_id", b.present?.lists, "listed");

      if (first && (books.length || reviews.length)) {
        run(`INSERT INTO events(user_id, kind, detail) VALUES (?, 'joined', ?)`, u.id, JSON.stringify({ books: books.length, read: books.filter((x) => x.status === "read").length }));
        events++;
      }
      run(`UPDATE users SET last_sync_at = datetime('now') WHERE id = ?`, u.id);
      return { books: books.length, reviews: reviews.length, lists: lists.length, events, first };
    });
    return c.json(result);
  });

  // ───────────── reading other people (privacy-checked) ─────────────

  interface EventRow { id: number; user_id: number; kind: string; book_key: string | null; title: string | null; author: string | null; cover_id: number | null; rating: number | null; ref_id: string | null; visibility: Vis; detail: string | null; created_at: string; username: string; display_name: string; profile_visibility: Vis; share_activity: number }

  const visibleEvent = (e: EventRow, rel: Relation) => {
    const bookKind = ["started", "finished", "rated", "abandoned", "joined"].includes(e.kind);
    if (rel !== "self" && bookKind && !e.share_activity) return false;
    return canSee(e.visibility, e.profile_visibility, rel);
  };
  const eventOut = (e: EventRow) => ({
    id: e.id, kind: e.kind, book_key: e.book_key, title: e.title, author: e.author, cover_id: e.cover_id, rating: e.rating, ref_id: e.ref_id,
    detail: e.detail ? (e.kind === "joined" ? JSON.parse(e.detail) : e.detail) : null, at: e.created_at,
    user: { username: e.username, display_name: e.display_name },
  });

  app.get("/feed", auth, (c) => {
    const u = c.get("user");
    const before = Number(c.req.query("before") ?? 0) || Number.MAX_SAFE_INTEGER;
    const rows = qa<EventRow>(
      `SELECT e.*, u.username, u.display_name, u.profile_visibility, u.share_activity FROM events e JOIN users u ON u.id = e.user_id
       WHERE e.id < ? AND (e.user_id IN (SELECT friend_id FROM friends WHERE user_id = ?))
       ORDER BY e.id DESC LIMIT 120`,
      before, u.id,
    );
    const out = rows.filter((e) => visibleEvent(e, "friend")).slice(0, 40).map(eventOut);
    return c.json({ events: out, next: out.length === 40 ? out[out.length - 1].id : null });
  });

  const profileOf = (viewer: User, owner: User) => {
    const rel = relation(viewer.id, owner.id);
    const visible = canSee("public", owner.profile_visibility, rel);
    return { rel, visible };
  };

  app.get("/users/:username", auth, (c) => {
    const viewer = c.get("user");
    const owner = userByName((c.req.param("username") ?? ""));
    if (!owner) throw bad("No such user", 404);
    const { rel, visible } = profileOf(viewer, owner);
    const base = { ...publicUser(owner), relation: rel, profile_visibility: owner.profile_visibility, visible };
    if (!visible) return c.json(base);
    const activity = owner.share_activity || rel === "self";
    const year = new Date().getFullYear().toString();
    const counts = activity
      ? q1<{ read: number; read_year: number; reading: number; want: number; reviews: number }>(
          `SELECT (SELECT count(*) FROM books WHERE user_id = ? AND status = 'read') AS read,
                  (SELECT count(*) FROM books WHERE user_id = ? AND status = 'read' AND substr(finish_date,1,4) = ?) AS read_year,
                  (SELECT count(*) FROM books WHERE user_id = ? AND status = 'reading') AS reading,
                  (SELECT count(*) FROM books WHERE user_id = ? AND status = 'want_to_read') AS want,
                  (SELECT count(*) FROM reviews WHERE user_id = ?) AS reviews`,
          owner.id, owner.id, year, owner.id, owner.id, owner.id,
        )
      : null;
    const books = (where: string, order: string, limit: number) =>
      activity ? qa(`SELECT book_key, title, author, cover_id, status, rating, favourite, finish_date FROM books WHERE user_id = ? AND ${where} ORDER BY ${order} LIMIT ?`, owner.id, limit) : [];
    return c.json({
      ...base,
      counts,
      reading: books("status = 'reading'", "updated_at DESC", 6),
      favourites: books("favourite = 1", "coalesce(rating,0) DESC, finish_date DESC", 12),
      recent: books("status = 'read'", "finish_date IS NULL, finish_date DESC, updated_at DESC", 18),
    });
  });

  app.get("/users/:username/activity", auth, (c) => {
    const viewer = c.get("user");
    const owner = userByName((c.req.param("username") ?? ""));
    if (!owner) throw bad("No such user", 404);
    const rel = relation(viewer.id, owner.id);
    const before = Number(c.req.query("before") ?? 0) || Number.MAX_SAFE_INTEGER;
    const rows = qa<EventRow>(
      `SELECT e.*, u.username, u.display_name, u.profile_visibility, u.share_activity FROM events e JOIN users u ON u.id = e.user_id
       WHERE e.user_id = ? AND e.id < ? ORDER BY e.id DESC LIMIT 120`,
      owner.id, before,
    );
    const out = rows.filter((e) => visibleEvent(e, rel)).slice(0, 40).map(eventOut);
    return c.json({ events: out, next: out.length === 40 ? out[out.length - 1].id : null });
  });

  app.get("/users/:username/reviews", auth, (c) => {
    const viewer = c.get("user");
    const owner = userByName((c.req.param("username") ?? ""));
    if (!owner) throw bad("No such user", 404);
    const rel = relation(viewer.id, owner.id);
    const rows = qa<{ visibility: Vis } & Record<string, unknown>>(`SELECT * FROM reviews WHERE user_id = ? ORDER BY review_date DESC, updated_at DESC LIMIT 200`, owner.id);
    return c.json(rows.filter((r) => canSee(r.visibility, owner.profile_visibility, rel)).map(({ user_id: _u, ...r }) => r));
  });

  app.get("/users/:username/lists", auth, (c) => {
    const viewer = c.get("user");
    const owner = userByName((c.req.param("username") ?? ""));
    if (!owner) throw bad("No such user", 404);
    const rel = relation(viewer.id, owner.id);
    const rows = qa<{ visibility: Vis; items: string } & Record<string, unknown>>(`SELECT * FROM lists WHERE user_id = ? ORDER BY updated_at DESC`, owner.id);
    return c.json(rows.filter((l) => canSee(l.visibility, owner.profile_visibility, rel)).map(({ user_id: _u, ...l }) => ({ ...l, items: JSON.parse(l.items) })));
  });

  /** Friends' takes on one book: status, rating and any review the viewer may see. */
  app.get("/books/:key/friends", auth, (c) => {
    const u = c.get("user");
    const key = (c.req.param("key") ?? "");
    const rows = qa<{ id: number; username: string; display_name: string; profile_visibility: Vis; share_activity: number; status: string; rating: number | null; finish_date: string | null; favourite: number }>(
      `SELECT u.id, u.username, u.display_name, u.profile_visibility, u.share_activity, b.status, b.rating, b.finish_date, b.favourite
       FROM friends f JOIN users u ON u.id = f.friend_id JOIN books b ON b.user_id = u.id AND b.book_key = ?
       WHERE f.user_id = ? ORDER BY b.updated_at DESC`,
      key, u.id,
    );
    const out = rows
      .filter((r) => r.share_activity && canSee("public", r.profile_visibility, "friend"))
      .map((r) => {
        const review = q1<{ title: string | null; body: string; spoilers: number; review_date: string; visibility: Vis }>(
          `SELECT title, body, spoilers, review_date, visibility FROM reviews WHERE user_id = ? AND book_key = ? ORDER BY review_date DESC LIMIT 1`,
          r.id, key,
        );
        return {
          user: { username: r.username, display_name: r.display_name },
          status: r.status, rating: r.rating, finish_date: r.finish_date, favourite: !!r.favourite,
          review: review && canSee(review.visibility, r.profile_visibility, "friend") ? { title: review.title, body: review.body, spoilers: !!review.spoilers, review_date: review.review_date } : null,
        };
      });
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
    const res = tx(db, () => {
      let seq = (q1<{ s: number | null }>(`SELECT max(seq) AS s FROM vault WHERE user_id = ?`, u.id)?.s ?? 0);
      let accepted = 0;
      let stale = 0;
      const prev = db.prepare(`SELECT updated_at FROM vault WHERE user_id = ? AND tbl = ? AND uid = ?`);
      const up = db.prepare(
        `INSERT INTO vault(user_id, tbl, uid, data, updated_at, deleted, seq) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, tbl, uid) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, deleted = excluded.deleted, seq = excluded.seq`,
      );
      for (const ch of changes) {
        const p = prev.get(u.id, ch.tbl, ch.uid) as { updated_at: string } | undefined;
        if (p && p.updated_at > ch.updated_at) {
          stale++;
          continue;
        }
        up.run(u.id, ch.tbl, ch.uid, ch.deleted ? null : JSON.stringify(ch.data), ch.updated_at, ch.deleted ? 1 : 0, ++seq);
        accepted++;
      }
      return { accepted, stale, cursor: seq };
    });
    return c.json(res);
  });

  /** Everything changed since `since` (a cursor from a previous pull or push), in order. */
  app.get("/vault/pull", auth, (c) => {
    const u = c.get("user");
    const since = Number(c.req.query("since") ?? 0) || 0;
    const limit = Math.min(10_000, Number(c.req.query("limit") ?? 5000) || 5000);
    const rows = qa<{ tbl: string; uid: string; data: string | null; updated_at: string; deleted: number; seq: number }>(
      `SELECT tbl, uid, data, updated_at, deleted, seq FROM vault WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
      u.id, since, limit + 1,
    );
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    return c.json({
      changes: page.map((r) => ({ tbl: r.tbl, uid: r.uid, updated_at: r.updated_at, deleted: !!r.deleted, data: r.data ? JSON.parse(r.data) : null })),
      cursor: page.length ? page[page.length - 1].seq : since,
      more,
    });
  });

  /** Wipe the vault (turning library sync off and choosing to remove server copies). */
  app.delete("/vault", auth, (c) => {
    run(`DELETE FROM vault WHERE user_id = ?`, c.get("user").id);
    return c.json({ ok: true });
  });

  return app;
}
