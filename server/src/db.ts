import { MongoClient, type Collection, type Db } from "mongodb";

/**
 * MongoDB storage. Collections mirror the original relational model; unique
 * indexes enforce the same invariants, a TTL index expires sessions, and
 * `counters` hands out monotonic sequence numbers for events and the vault.
 * Private data never arrives here: clients only send what is shared (plus the
 * owner-only library vault when the user opts in).
 */
export type Vis = "private" | "friends" | "public";

export interface UserDoc {
  _id: number;
  username: string;
  display_name: string;
  email: string;
  password_hash: string;
  profile_visibility: Vis;
  share_activity: boolean;
  bio: string | null;
  created_at: Date;
  last_sync_at: Date | null;
}
export interface SessionDoc { _id: string; user_id: number; created_at: Date; expires_at: Date }
export interface RequestDoc { from_id: number; to_id: number; created_at: Date }
export interface FriendDoc { user_id: number; friend_id: number; since: Date }
export interface BookDoc {
  user_id: number; book_key: string; title: string; author: string | null; cover_id: number | null; status: string;
  rating: number | null; favourite: boolean; start_date: string | null; finish_date: string | null; updated_at: string;
}
export interface ReviewDoc {
  user_id: number; client_id: string; book_key: string; book_title: string; book_author: string | null; cover_id: number | null;
  title: string | null; body: string; spoilers: boolean; rating: number | null; review_date: string; visibility: Exclude<Vis, "private">; updated_at: string;
}
export interface ListDoc {
  user_id: number; client_id: string; name: string; description: string | null; ranked: boolean; visibility: Exclude<Vis, "private">;
  items: { book_key: string; title: string; author?: string | null; cover_id?: number | null; note?: string | null }[]; updated_at: string;
}
export interface EventDoc {
  _id: number; user_id: number; kind: string; book_key: string | null; title: string | null; author: string | null; cover_id: number | null;
  rating: number | null; ref_id: string | null; visibility: Exclude<Vis, "private">; detail: string | null; created_at: Date;
}
export interface VaultDoc { user_id: number; tbl: string; uid: string; data: Record<string, unknown> | null; updated_at: string; deleted: boolean; seq: number }

export interface Store {
  db: Db;
  users: Collection<UserDoc>;
  sessions: Collection<SessionDoc>;
  requests: Collection<RequestDoc>;
  friends: Collection<FriendDoc>;
  books: Collection<BookDoc>;
  reviews: Collection<ReviewDoc>;
  lists: Collection<ListDoc>;
  events: Collection<EventDoc>;
  vault: Collection<VaultDoc>;
  counters: Collection<{ _id: string; seq: number }>;
  /** Reserve `n` consecutive numbers from a named counter; returns the first. */
  next(name: string, n?: number): Promise<number>;
  close(): Promise<void>;
}

export async function openStore(uri: string, dbName = "bookmarked"): Promise<Store> {
  const client = new MongoClient(uri, { appName: "bookmarked-server" });
  await client.connect();
  const db = client.db(dbName);
  const s: Store = {
    db,
    users: db.collection("users"),
    sessions: db.collection("sessions"),
    requests: db.collection("friend_requests"),
    friends: db.collection("friends"),
    books: db.collection("books"),
    reviews: db.collection("reviews"),
    lists: db.collection("lists"),
    events: db.collection("events"),
    vault: db.collection("vault"),
    counters: db.collection("counters"),
    async next(name, n = 1) {
      const r = await s.counters.findOneAndUpdate({ _id: name }, { $inc: { seq: n } }, { upsert: true, returnDocument: "after" });
      return r!.seq - n + 1;
    },
    close: () => client.close(),
  };
  await Promise.all([
    s.users.createIndex({ username: 1 }, { unique: true }),
    s.users.createIndex({ email: 1 }, { unique: true }),
    s.sessions.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }),
    s.sessions.createIndex({ user_id: 1 }),
    s.requests.createIndex({ from_id: 1, to_id: 1 }, { unique: true }),
    s.requests.createIndex({ to_id: 1 }),
    s.friends.createIndex({ user_id: 1, friend_id: 1 }, { unique: true }),
    s.books.createIndex({ user_id: 1, book_key: 1 }, { unique: true }),
    s.books.createIndex({ book_key: 1 }),
    s.reviews.createIndex({ user_id: 1, client_id: 1 }, { unique: true }),
    s.reviews.createIndex({ book_key: 1 }),
    s.lists.createIndex({ user_id: 1, client_id: 1 }, { unique: true }),
    s.events.createIndex({ user_id: 1, _id: -1 }),
    s.vault.createIndex({ user_id: 1, tbl: 1, uid: 1 }, { unique: true }),
    s.vault.createIndex({ user_id: 1, seq: 1 }),
  ]);
  return s;
}

/** Removes every document belonging to a user (account deletion). */
export async function deleteUserData(s: Store, userId: number): Promise<void> {
  await Promise.all([
    s.sessions.deleteMany({ user_id: userId }),
    s.requests.deleteMany({ $or: [{ from_id: userId }, { to_id: userId }] }),
    s.friends.deleteMany({ $or: [{ user_id: userId }, { friend_id: userId }] }),
    s.books.deleteMany({ user_id: userId }),
    s.reviews.deleteMany({ user_id: userId }),
    s.lists.deleteMany({ user_id: userId }),
    s.events.deleteMany({ user_id: userId }),
    s.vault.deleteMany({ user_id: userId }),
    s.counters.deleteOne({ _id: `vault:${userId}` }),
  ]);
  await s.users.deleteOne({ _id: userId });
}
