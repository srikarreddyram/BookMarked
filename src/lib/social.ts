/**
 * Accounts & social client (PRD Addendum A).
 *
 * The local database stays the source of truth. When signed in, a snapshot of
 * *shareable* data is pushed to the user's Bookmarked server: reading status,
 * dates, ratings, favourites, and reviews/lists not marked private. Notes,
 * sessions, shelves, goals and search history never leave this Mac.
 */
import { db, one } from "./db";
import { getSetting, setSetting } from "./repo/settings";

export type Visibility = "private" | "friends" | "public";

export interface Account {
  server: string;
  token: string;
  user: Me;
}

export interface Me {
  username: string;
  display_name: string;
  email: string;
  bio: string | null;
  joined: string;
  profile_visibility: Visibility;
  share_activity: boolean;
  last_sync_at: string | null;
}

export const DEFAULT_SERVER = "http://localhost:8787";

export async function getAccount(): Promise<Account | null> {
  return getSetting<Account | null>("account", null);
}

async function saveAccount(a: Account | null) {
  await setSetting("account", a);
}

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

/** Indirection so tests can route requests to an in-process server. */
let fetcher: typeof fetch = (...args) => fetch(...args);
export function setFetcher(f: typeof fetch) {
  fetcher = f;
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown; account?: Account | null; server?: string } = {}): Promise<T> {
  const account = opts.account === undefined ? await getAccount() : opts.account;
  const server = (opts.server ?? account?.server ?? DEFAULT_SERVER).replace(/\/+$/, "");
  let res: Response;
  try {
    res = await fetcher(`${server}${path}`, {
      method: opts.method ?? (opts.body ? "POST" : "GET"),
      headers: { "Content-Type": "application/json", ...(account?.token ? { Authorization: `Bearer ${account.token}` } : {}) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    throw new ApiError(`Can't reach the server at ${server}. You can keep using Bookmarked offline.`, 0);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    if (res.status === 401 && account) await saveAccount(null); // token expired or revoked
    throw new ApiError(data.error ?? `Server error (${res.status})`, res.status);
  }
  return data as T;
}

// ───────────── account lifecycle ─────────────

export async function signUp(server: string, input: { username: string; display_name: string; email: string; password: string }) {
  const r = await api<{ token: string; user: Me }>("/auth/signup", { body: input, account: null, server });
  await saveAccount({ server, token: r.token, user: r.user });
  return r.user;
}

export async function signIn(server: string, login: string, password: string) {
  const r = await api<{ token: string; user: Me }>("/auth/login", { body: { login, password }, account: null, server });
  await saveAccount({ server, token: r.token, user: r.user });
  return r.user;
}

export async function signOut() {
  const a = await getAccount();
  if (a) await api("/auth/logout", { method: "POST", account: a }).catch(() => {});
  await saveAccount(null);
  await setSetting("last-sync", null);
}

export async function refreshMe(): Promise<Me | null> {
  const a = await getAccount();
  if (!a) return null;
  const user = await api<Me>("/me", { account: a });
  await saveAccount({ ...a, user });
  return user;
}

export async function updateProfile(patch: Partial<Pick<Me, "display_name" | "profile_visibility" | "share_activity" | "bio">>) {
  const a = await getAccount();
  if (!a) throw new Error("Not signed in");
  const user = await api<Me>("/me", { method: "PATCH", body: patch, account: a });
  await saveAccount({ ...a, user });
  return user;
}

export async function deleteAccount(password: string) {
  const a = await getAccount();
  if (!a) return;
  await api("/me", { method: "DELETE", body: { password }, account: a });
  await saveAccount(null);
}

// ───────────── snapshot & sync ─────────────

/** Stable cross-install identity of a work: its Open Library key, or a manual-work fingerprint. */
export const bookKeySql = `coalesce(w.open_library_key, 'm:' || w.normalized_title || '|' || coalesce((SELECT a.normalized_name FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id ORDER BY wa.position LIMIT 1), ''))`;
const firstAuthorSql = `(SELECT a.name FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = w.id ORDER BY wa.position LIMIT 1)`;

export interface Snapshot {
  books: Record<string, unknown>[];
  reviews: Record<string, unknown>[];
  lists: { client_id: string; name: string; description: string | null; ranked: boolean; visibility: Visibility; items: Record<string, unknown>[]; updated_at: string }[];
  present: { books: string[]; reviews: string[]; lists: string[] };
}

export async function buildSnapshot(): Promise<Snapshot> {
  const d = db();
  const books = await d.query<Record<string, unknown> & { book_key: string; favourite: number }>(
    `SELECT ${bookKeySql} AS book_key, w.title, ${firstAuthorSql} AS author, w.primary_cover_id AS cover_id, pb.reading_status AS status,
       pr.rating, pb.is_favourite AS favourite, pb.start_date, pb.finish_date,
       max(pb.updated_at, coalesce(pr.updated_at, '')) AS updated_at
     FROM personal_books pb JOIN works w ON w.id = pb.work_id LEFT JOIN personal_ratings pr ON pr.personal_book_id = pb.id`,
  );
  const reviews = await d.query<Record<string, unknown> & { client_id: string; spoilers: number }>(
    `SELECT 'r' || r.id AS client_id, ${bookKeySql} AS book_key, w.title AS book_title, ${firstAuthorSql} AS book_author, w.primary_cover_id AS cover_id,
       r.title, r.review_body AS body, r.contains_spoilers AS spoilers, coalesce(r.rating_snapshot, pr.rating) AS rating, r.review_date, r.visibility, r.updated_at
     FROM personal_reviews r JOIN personal_books pb ON pb.id = r.personal_book_id JOIN works w ON w.id = pb.work_id
     LEFT JOIN personal_ratings pr ON pr.personal_book_id = pb.id
     WHERE r.visibility != 'private'`,
  );
  const lists = await d.query<{ id: number; name: string; description: string | null; is_ranked: number; visibility: Visibility; updated_at: string }>(
    `SELECT id, name, description, is_ranked, visibility, updated_at FROM custom_lists WHERE visibility != 'private'`,
  );
  const listOut: Snapshot["lists"] = [];
  for (const l of lists) {
    const items = await d.query<Record<string, unknown>>(
      `SELECT ${bookKeySql} AS book_key, w.title, ${firstAuthorSql} AS author, w.primary_cover_id AS cover_id, i.note
       FROM custom_list_items i JOIN works w ON w.id = i.work_id WHERE i.list_id = ? ORDER BY i.position`,
      [l.id],
    );
    listOut.push({ client_id: `l${l.id}`, name: l.name, description: l.description, ranked: !!l.is_ranked, visibility: l.visibility, items, updated_at: l.updated_at });
  }
  return {
    books: books.map((b) => ({ ...b, favourite: !!b.favourite })),
    reviews: reviews.map((r) => ({ ...r, spoilers: !!r.spoilers })),
    lists: listOut,
    present: { books: books.map((b) => b.book_key), reviews: reviews.map((r) => r.client_id), lists: listOut.map((l) => l.client_id) },
  };
}

export interface SyncState {
  status: "signed-out" | "idle" | "syncing" | "offline" | "error";
  at: string | null;
  message?: string;
}

let state: SyncState = { status: "signed-out", at: null };
const listeners = new Set<(s: SyncState) => void>();
export const onSyncState = (fn: (s: SyncState) => void) => {
  listeners.add(fn);
  fn(state);
  return () => {
    listeners.delete(fn);
  };
};
const setState = (s: SyncState) => ((state = s), listeners.forEach((l) => l(s)));

let running: Promise<SyncState> | null = null;

/** Notified when a pull from another device changed the local library (UI refresh). */
const libraryChanged = new Set<() => void>();
export const onLibraryChanged = (fn: () => void) => {
  libraryChanged.add(fn);
  return () => {
    libraryChanged.delete(fn);
  };
};

export async function syncNow(): Promise<SyncState> {
  if (running) return running;
  running = (async () => {
    const a = await getAccount();
    if (!a) return (setState({ status: "signed-out", at: null }), state);
    setState({ status: "syncing", at: state.at });
    try {
      // Own devices first (so the shared snapshot reflects the merged library), then friends.
      const { isLibrarySyncOn, syncLibrary } = await import("./vault");
      if (await isLibrarySyncOn()) {
        const r = await syncLibrary(a);
        if (r.applied) libraryChanged.forEach((fn) => fn());
      }
      await api("/sync", { body: await buildSnapshot(), account: a });
      const at = new Date().toISOString();
      await setSetting("last-sync", at);
      setState({ status: "idle", at });
    } catch (e) {
      const err = e as ApiError;
      setState({ status: err.status === 0 ? "offline" : "error", at: state.at, message: err.message });
    }
    return state;
  })().finally(() => (running = null));
  return running;
}

let timer: ReturnType<typeof setTimeout> | null = null;
/** Debounced sync after local edits. Cheap no-op when signed out. */
export function scheduleSync(delayMs = 4000) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void syncNow(), delayMs);
}

let interval: ReturnType<typeof setInterval> | null = null;
export async function startSyncLoop() {
  const a = await getAccount();
  setState({ status: a ? "idle" : "signed-out", at: await getSetting<string | null>("last-sync", null) });
  if (!a) return;
  void syncNow();
  if (!interval) interval = setInterval(() => void syncNow(), 10 * 60_000);
}

// ───────────── social reads ─────────────

export interface PublicUser {
  username: string;
  display_name: string;
  bio: string | null;
  joined: string;
}
export type Relation = "self" | "friend" | "outgoing" | "incoming" | "none";

export interface FeedEvent {
  id: number;
  kind: "joined" | "started" | "finished" | "rated" | "reviewed" | "listed" | "abandoned";
  book_key: string | null;
  title: string | null;
  author: string | null;
  cover_id: number | null;
  rating: number | null;
  ref_id: string | null;
  detail: string | { books: number; read: number } | null;
  at: string;
  user: { username: string; display_name: string };
}

export interface SocialBook {
  book_key: string;
  title: string;
  author: string | null;
  cover_id: number | null;
  status: string;
  rating: number | null;
  favourite: number;
  finish_date: string | null;
}

export interface Profile extends PublicUser {
  relation: Relation;
  profile_visibility: Visibility;
  visible: boolean;
  counts?: { read: number; read_year: number; reading: number; want: number; reviews: number } | null;
  reading?: SocialBook[];
  favourites?: SocialBook[];
  recent?: SocialBook[];
}

export interface SharedReview {
  client_id: string;
  book_key: string;
  book_title: string;
  book_author: string | null;
  cover_id: number | null;
  title: string | null;
  body: string;
  spoilers: number;
  rating: number | null;
  review_date: string;
  visibility: Visibility;
}

export interface SharedList {
  client_id: string;
  name: string;
  description: string | null;
  ranked: number;
  visibility: Visibility;
  items: { book_key: string; title: string; author: string | null; cover_id: number | null; note: string | null }[];
  updated_at: string;
}

export const social = {
  feed: (before?: number) => api<{ events: FeedEvent[]; next: number | null }>(`/feed${before ? `?before=${before}` : ""}`),
  friends: () => api<(PublicUser & { since: string; read_this_year: number | null })[]>("/friends"),
  requests: () => api<{ incoming: (PublicUser & { at: string })[]; outgoing: (PublicUser & { at: string })[] }>("/friends/requests"),
  search: (q: string) => api<(PublicUser & { relation: Relation })[]>(`/users/search?q=${encodeURIComponent(q)}`),
  request: (username: string) => api<{ relation: Relation }>("/friends/requests", { body: { username } }),
  accept: (username: string) => api<{ relation: Relation }>(`/friends/requests/${encodeURIComponent(username)}/accept`, { method: "POST" }),
  decline: (username: string) => api<{ relation: Relation }>(`/friends/requests/${encodeURIComponent(username)}/decline`, { method: "POST" }),
  unfriend: (username: string) => api<{ relation: Relation }>(`/friends/${encodeURIComponent(username)}`, { method: "DELETE" }),
  profile: (username: string) => api<Profile>(`/users/${encodeURIComponent(username)}`),
  activity: (username: string, before?: number) => api<{ events: FeedEvent[]; next: number | null }>(`/users/${encodeURIComponent(username)}/activity${before ? `?before=${before}` : ""}`),
  reviews: (username: string) => api<SharedReview[]>(`/users/${encodeURIComponent(username)}/reviews`),
  lists: (username: string) => api<SharedList[]>(`/users/${encodeURIComponent(username)}/lists`),
  bookFriends: (key: string) =>
    api<{ user: { username: string; display_name: string }; status: string; rating: number | null; finish_date: string | null; favourite: boolean; review: { title: string | null; body: string; spoilers: boolean; review_date: string } | null }[]>(
      `/books/${encodeURIComponent(key)}/friends`,
    ),
};

/** Resolve a shared book key to a local work id (manual-work keys match on title + author). */
export async function workIdForKey(key: string): Promise<number | null> {
  if (!key.startsWith("m:")) {
    const r = await one<{ id: number }>(`SELECT id FROM works WHERE open_library_key = ?`, [key]);
    return r?.id ?? null;
  }
  const r = await one<{ id: number }>(`SELECT w.id FROM works w WHERE ${bookKeySql} = ? LIMIT 1`, [key]);
  return r?.id ?? null;
}

export async function bookKeyForWork(workId: number): Promise<string | null> {
  const r = await one<{ k: string }>(`SELECT ${bookKeySql} AS k FROM works w WHERE w.id = ?`, [workId]);
  return r?.k ?? null;
}
