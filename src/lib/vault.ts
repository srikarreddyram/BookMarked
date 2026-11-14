/**
 * Library sync across a user's own devices (PRD Addendum B, FR-18).
 *
 * Local writes are captured by triggers into sync_outbox (migration 0003).
 * push(): serialise outbox rows with references as stable keys, send to the
 *         server vault (last-writer-wins per row), clear what was sent.
 * pull(): fetch changes since our cursor and apply them in dependency order
 *         inside one transaction with sync_meta.applying = 1, so applying a
 *         remote change never re-enters the outbox (no echo).
 */
import { db, placeholders, type SqlParam, type Statement } from "./db";
import { createManualWork } from "./repo/catalogue";
import { getSetting, setSetting } from "./repo/settings";
import { api, type Account } from "./social";

type RefKind = { col: string; kind: "work" } | { col: string; kind: "edition" } | { col: string; kind: "parent"; table: string };

interface Spec {
  tbl: string;
  key: string; // rowid alias for lookups
  cols: string[];
  refs: RefKind[];
}

/** Dependency order: parents before children. */
export const SPECS: Spec[] = [
  { tbl: "personal_books", key: "id", cols: ["reading_status", "format", "date_added", "start_date", "finish_date", "current_page", "total_pages", "is_favourite"], refs: [{ col: "work_id", kind: "work" }, { col: "selected_edition_id", kind: "edition" }] },
  { tbl: "shelves", key: "id", cols: ["name", "color", "created_at"], refs: [] },
  { tbl: "custom_lists", key: "id", cols: ["name", "description", "is_ranked", "visibility", "created_at"], refs: [{ col: "cover_work_id", kind: "work" }] },
  { tbl: "reads", key: "id", cols: ["status", "start_date", "start_date_precision", "finish_date", "finish_date_precision", "created_at"], refs: [{ col: "personal_book_id", kind: "parent", table: "personal_books" }] },
  { tbl: "personal_ratings", key: "id", cols: ["rating", "created_at"], refs: [{ col: "personal_book_id", kind: "parent", table: "personal_books" }] },
  { tbl: "personal_reviews", key: "id", cols: ["title", "review_body", "contains_spoilers", "review_date", "rating_snapshot", "visibility", "created_at"], refs: [{ col: "personal_book_id", kind: "parent", table: "personal_books" }] },
  { tbl: "reading_sessions", key: "id", cols: ["session_date", "start_page", "end_page", "pages_read", "duration_minutes", "notes", "created_at"], refs: [{ col: "personal_book_id", kind: "parent", table: "personal_books" }] },
  { tbl: "personal_notes", key: "id", cols: ["note", "created_at"], refs: [{ col: "personal_book_id", kind: "parent", table: "personal_books" }] },
  { tbl: "shelf_books", key: "rowid", cols: ["added_at"], refs: [{ col: "shelf_id", kind: "parent", table: "shelves" }, { col: "personal_book_id", kind: "parent", table: "personal_books" }] },
  { tbl: "custom_list_items", key: "id", cols: ["position", "note", "added_at"], refs: [{ col: "list_id", kind: "parent", table: "custom_lists" }, { col: "work_id", kind: "work" }] },
  { tbl: "reading_goals", key: "year", cols: ["year", "target_books", "target_pages"], refs: [] },
];
const SPEC = new Map(SPECS.map((s) => [s.tbl, s]));
const ORDER = new Map(SPECS.map((s, i) => [s.tbl, i]));

export interface BookRef {
  key: string;
  title: string;
  author: string | null;
  cover_id: number | null;
}

export interface VaultChange {
  tbl: string;
  uid: string;
  updated_at: string;
  deleted?: boolean;
  data?: Record<string, unknown> | null;
}

// ───────────── serialisation ─────────────

function selectSql(spec: Spec, n: number): string {
  const parts = ["t.uid AS __uid", "t.updated_at AS __updated_at", ...spec.cols.map((c) => `t.${c} AS ${c}`)];
  for (const r of spec.refs) {
    if (r.kind === "work") {
      parts.push(
        `(SELECT book_key FROM work_keys k WHERE k.work_id = t.${r.col}) AS ${r.col}__key`,
        `(SELECT title FROM works w WHERE w.id = t.${r.col}) AS ${r.col}__title`,
        `(SELECT primary_cover_id FROM works w WHERE w.id = t.${r.col}) AS ${r.col}__cover`,
        `(SELECT a.name FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = t.${r.col} ORDER BY wa.position LIMIT 1) AS ${r.col}__author`,
      );
    } else if (r.kind === "edition") {
      parts.push(`(SELECT open_library_id FROM editions e WHERE e.id = t.${r.col}) AS ${r.col}__ol`);
    } else {
      parts.push(`(SELECT p.uid FROM ${r.table} p WHERE p.${SPEC.get(r.table)!.key} = t.${r.col}) AS ${r.col}__uid`);
    }
  }
  return `SELECT ${parts.join(", ")} FROM ${spec.tbl} t WHERE t.uid IN (${placeholders(n)})`;
}

function toData(spec: Spec, row: Record<string, unknown>): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const c of spec.cols) data[c] = row[c];
  for (const r of spec.refs) {
    if (r.kind === "work") {
      data[r.col] =
        row[`${r.col}__key`] == null
          ? null
          : ({ key: row[`${r.col}__key`], title: row[`${r.col}__title`], author: row[`${r.col}__author`], cover_id: row[`${r.col}__cover`] } as BookRef);
    } else if (r.kind === "edition") data[r.col] = row[`${r.col}__ol`] ?? null;
    else data[r.col] = row[`${r.col}__uid`] ?? null;
  }
  return data;
}

/** Outbox entries → wire changes (missing rows become tombstones). */
export async function collectChanges(limit = 5000): Promise<{ changes: VaultChange[]; marks: { tbl: string; uid: string; changed_at: string }[] }> {
  const marks = await db().query<{ tbl: string; uid: string; changed_at: string }>(`SELECT tbl, uid, changed_at FROM sync_outbox ORDER BY changed_at LIMIT ?`, [limit]);
  const byTbl = new Map<string, typeof marks>();
  for (const m of marks) (byTbl.get(m.tbl) ?? byTbl.set(m.tbl, []).get(m.tbl)!).push(m);
  const changes: VaultChange[] = [];
  for (const [tbl, ms] of byTbl) {
    const spec = SPEC.get(tbl);
    if (!spec) continue;
    for (let i = 0; i < ms.length; i += 500) {
      const chunk = ms.slice(i, i + 500);
      const rows = await db().query<Record<string, unknown>>(selectSql(spec, chunk.length), chunk.map((m) => m.uid));
      const found = new Map(rows.map((r) => [r.__uid as string, r]));
      for (const m of chunk) {
        const r = found.get(m.uid);
        changes.push(r ? { tbl, uid: m.uid, updated_at: String(r.__updated_at || m.changed_at), data: toData(spec, r) } : { tbl, uid: m.uid, updated_at: m.changed_at, deleted: true });
      }
    }
  }
  return { changes, marks };
}

// ───────────── applying remote changes ─────────────

async function workIdFor(ref: BookRef | null, cache: Map<string, number>): Promise<number | null> {
  if (!ref) return null;
  if (cache.has(ref.key)) return cache.get(ref.key)!;
  const found = await db().query<{ work_id: number }>(`SELECT work_id FROM work_keys WHERE book_key = ? LIMIT 1`, [ref.key]);
  let id = found[0]?.work_id ?? null;
  if (id == null && ref.key.startsWith("m:")) {
    // A book this device doesn't have, added by hand elsewhere: recreate it.
    id = await createManualWork({ title: ref.title, author: ref.author || "Unknown" });
  }
  if (id != null) cache.set(ref.key, id);
  return id;
}

/** Applies changes atomically, parents first, deletions children-first, newest write wins. */
export async function applyChanges(changes: VaultChange[]): Promise<{ applied: number; skipped: number }> {
  if (!changes.length) return { applied: 0, skipped: 0 };
  const sorted = [...changes].sort((a, b) => (a.deleted === b.deleted ? 0 : a.deleted ? 1 : -1) || (a.deleted ? ORDER.get(b.tbl)! - ORDER.get(a.tbl)! : ORDER.get(a.tbl)! - ORDER.get(b.tbl)!));

  // Shelves are unique by name. If two devices created the same name with different
  // uids, every device picks the same winner (the smallest uid) and folds the loser
  // into it, remapping memberships, so all devices converge on one shelf.
  const shelfWinner = new Map<string, string>(); // any uid → canonical uid
  const localShelves = await db().query<{ uid: string; name: string }>(`SELECT uid, name FROM shelves`);
  const byName = new Map<string, Set<string>>();
  const addName = (name: string, uid: string) => (byName.get(name.toLowerCase()) ?? byName.set(name.toLowerCase(), new Set()).get(name.toLowerCase())!).add(uid);
  for (const l of localShelves) addName(l.name, l.uid);
  for (const c of changes) if (c.tbl === "shelves" && !c.deleted && typeof c.data?.name === "string") addName(c.data.name, c.uid);
  for (const uids of byName.values()) {
    const win = [...uids].sort()[0];
    for (const u of uids) shelfWinner.set(u, win);
  }
  const rewritten: VaultChange[] = [];
  for (const c of sorted) {
    if (c.tbl === "shelves" && !c.deleted && shelfWinner.get(c.uid) !== c.uid) continue; // loser: folded into winner
    if (c.tbl === "shelf_books" && !c.deleted && c.data && typeof c.data.shelf_id === "string") {
      const win = shelfWinner.get(c.data.shelf_id);
      if (win && win !== c.data.shelf_id) {
        rewritten.push({ ...c, uid: win + c.uid.slice(c.uid.indexOf("/")), data: { ...c.data, shelf_id: win } });
        continue;
      }
    }
    rewritten.push(c);
  }
  sorted.splice(0, sorted.length, ...rewritten);

  // Which parent uids will exist once this batch is applied?
  const incoming = new Map<string, Set<string>>();
  for (const c of sorted) if (!c.deleted) (incoming.get(c.tbl) ?? incoming.set(c.tbl, new Set()).get(c.tbl)!).add(c.uid);
  const parentExists = async (table: string, uid: unknown) => {
    if (typeof uid !== "string") return false;
    if (incoming.get(table)?.has(uid)) return true;
    return (await db().query(`SELECT 1 FROM ${table} WHERE uid = ?`, [uid])).length > 0;
  };

  const workCache = new Map<string, number>();
  const stmts: Statement[] = [{ sql: `UPDATE sync_meta SET applying = 1`, params: [] }];
  let skipped = 0;

  for (const c of sorted) {
    const spec = SPEC.get(c.tbl);
    if (!spec) {
      skipped++;
      continue;
    }
    if (c.deleted) {
      stmts.push({ sql: `DELETE FROM ${spec.tbl} WHERE uid = ? AND updated_at <= ?`, params: [c.uid, c.updated_at] });
      continue;
    }
    const d = c.data ?? {};
    const cols: string[] = ["uid", "updated_at", ...spec.cols];
    const vals: string[] = cols.map(() => "?");
    const params: SqlParam[] = [c.uid, c.updated_at, ...spec.cols.map((k) => (d[k] ?? null) as SqlParam)];
    let ok = true;
    for (const r of spec.refs) {
      const v = d[r.col];
      if (r.kind === "work") {
        const id = await workIdFor((v as BookRef | null) ?? null, workCache);
        if (id == null && v != null) ok = false;
        cols.push(r.col);
        vals.push("?");
        params.push(id);
      } else if (r.kind === "edition") {
        cols.push(r.col);
        vals.push(`(SELECT id FROM editions WHERE open_library_id = ?)`);
        params.push((v as string) ?? null);
      } else {
        if (!(await parentExists(r.table, v))) ok = false;
        cols.push(r.col);
        vals.push(`(SELECT ${SPEC.get(r.table)!.key} FROM ${r.table} WHERE uid = ?)`);
        params.push((v as string) ?? null);
      }
    }
    if (!ok) {
      skipped++;
      continue;
    }
    if (spec.tbl === "shelves") {
      // A local shelf with this name under a losing uid adopts the winner (memberships follow).
      stmts.push({
        sql: `UPDATE shelf_books SET uid = ? || substr(uid, instr(uid, '/')) WHERE shelf_id = (SELECT id FROM shelves WHERE name = ? COLLATE NOCASE AND uid != ?)`,
        params: [c.uid, (d.name as string) ?? "", c.uid],
      });
      // A folded shelf takes the winner's data outright (updated_at cleared so the upsert below applies).
      stmts.push({ sql: `UPDATE shelves SET uid = ?, updated_at = '' WHERE name = ? COLLATE NOCASE AND uid != ?`, params: [c.uid, (d.name as string) ?? "", c.uid] });
    }
    const updates = cols.filter((k) => k !== "uid").map((k) => `${k} = excluded.${k}`);
    stmts.push({
      sql: `INSERT INTO ${spec.tbl} (${cols.join(", ")}) VALUES (${vals.join(", ")})
            ON CONFLICT(uid) DO UPDATE SET ${updates.join(", ")} WHERE excluded.updated_at > ${spec.tbl}.updated_at`,
      params,
    });
  }
  stmts.push({ sql: `UPDATE sync_meta SET applying = 0`, params: [] });
  try {
    await db().batch(stmts);
  } catch (e) {
    await db().execute(`UPDATE sync_meta SET applying = 0`).catch(() => {});
    throw e;
  }
  return { applied: changes.length - skipped, skipped };
}

// ───────────── orchestration ─────────────

export const isLibrarySyncOn = () => getSetting<boolean>("library-sync", false);

/** Turn on: queue every existing row so this device's library reaches the vault. */
export async function enableLibrarySync(): Promise<void> {
  await setSetting("library-sync", true);
  await db().batch(
    SPECS.map((s) => ({ sql: `INSERT OR IGNORE INTO sync_outbox(tbl, uid) SELECT '${s.tbl}', uid FROM ${s.tbl} WHERE uid IS NOT NULL`, params: [] })),
  );
}

export async function disableLibrarySync(wipeServer: boolean, account: Account | null): Promise<void> {
  await setSetting("library-sync", false);
  if (wipeServer && account) await api("/vault", { method: "DELETE", account });
}

export interface LibrarySyncResult {
  pushed: number;
  pulled: number;
  applied: number;
}

export async function syncLibrary(account: Account): Promise<LibrarySyncResult> {
  let pushed = 0;
  // Push everything queued, in chunks.
  for (;;) {
    const { changes, marks } = await collectChanges(5000);
    if (!changes.length) break;
    await api("/vault/push", { body: { changes }, account });
    // Only clear entries not modified again while we were pushing.
    await db().batch(marks.map((m) => ({ sql: `DELETE FROM sync_outbox WHERE tbl = ? AND uid = ? AND changed_at <= ?`, params: [m.tbl, m.uid, m.changed_at] })));
    pushed += changes.length;
    if (changes.length < 5000) break;
  }
  // Pull since our cursor.
  let cursor = await getSetting<number>("vault-cursor", 0);
  let pulled = 0;
  let applied = 0;
  for (;;) {
    const page = await api<{ changes: VaultChange[]; cursor: number; more: boolean }>(`/vault/pull?since=${cursor}&limit=5000`, { account });
    const r = await applyChanges(page.changes);
    pulled += page.changes.length;
    applied += r.applied;
    cursor = page.cursor;
    await setSetting("vault-cursor", cursor);
    if (!page.more) break;
  }
  return { pushed, pulled, applied };
}
