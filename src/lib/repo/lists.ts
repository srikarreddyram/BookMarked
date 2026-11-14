import { db, one } from "../db";
import type { CustomList, WorkCard } from "../types";
import { CARD_COLUMNS, CARD_JOINS } from "./catalogue";

export async function lists(): Promise<CustomList[]> {
  return db().query<CustomList>(
    `SELECT l.*, (SELECT count(*) FROM custom_list_items i WHERE i.list_id = l.id) AS item_count,
       (SELECT group_concat(primary_cover_id) FROM (SELECT w.primary_cover_id FROM custom_list_items i JOIN works w ON w.id = i.work_id
          WHERE i.list_id = l.id AND w.primary_cover_id IS NOT NULL ORDER BY i.position LIMIT 5)) AS cover_ids
     FROM custom_lists l ORDER BY l.updated_at DESC, l.id DESC`,
  );
}

export async function getList(id: number) {
  const list = await one<CustomList>(
    `SELECT l.*, (SELECT count(*) FROM custom_list_items i WHERE i.list_id = l.id) AS item_count, NULL AS cover_ids
     FROM custom_lists l WHERE l.id = ?`,
    [id],
  );
  if (!list) return undefined;
  const items = await db().query<WorkCard & { item_id: number; position: number; note: string | null }>(
    `SELECT ${CARD_COLUMNS}, i.id AS item_id, i.position, i.note
     FROM custom_list_items i JOIN works w ON w.id = i.work_id ${CARD_JOINS}
     WHERE i.list_id = ? ORDER BY i.position, i.id`,
    [id],
  );
  return { ...list, items };
}

export async function createList(name: string, description: string | null = null, ranked = true): Promise<number> {
  return (
    await db().execute(`INSERT INTO custom_lists(name, description, is_ranked) VALUES (?, ?, ?)`, [
      name.trim(),
      description?.trim() || null,
      ranked ? 1 : 0,
    ])
  ).last_insert_id;
}

export async function updateList(
  id: number,
  patch: { name?: string; description?: string | null; is_ranked?: boolean; cover_work_id?: number | null; visibility?: "private" | "friends" | "public" },
): Promise<void> {
  await db().execute(
    `UPDATE custom_lists SET name = coalesce(?, name), description = CASE WHEN ? THEN ? ELSE description END,
       is_ranked = coalesce(?, is_ranked), cover_work_id = CASE WHEN ? THEN ? ELSE cover_work_id END,
       visibility = coalesce(?, visibility), updated_at = datetime('now')
     WHERE id = ?`,
    [
      patch.name?.trim() ?? null,
      patch.description !== undefined ? 1 : 0,
      patch.description?.trim() || null,
      patch.is_ranked === undefined ? null : patch.is_ranked ? 1 : 0,
      patch.cover_work_id !== undefined ? 1 : 0,
      patch.cover_work_id ?? null,
      patch.visibility ?? null,
      id,
    ],
  );
}

export async function deleteList(id: number): Promise<void> {
  await db().execute(`DELETE FROM custom_lists WHERE id = ?`, [id]);
}

export async function addToList(listId: number, workId: number): Promise<boolean> {
  const res = await db().batch([
    {
      sql: `INSERT OR IGNORE INTO custom_list_items(list_id, work_id, position)
            VALUES (?, ?, coalesce((SELECT max(position) + 1 FROM custom_list_items WHERE list_id = ?), 0))`,
      params: [listId, workId, listId],
    },
    { sql: `UPDATE custom_lists SET updated_at = datetime('now') WHERE id = ?`, params: [listId] },
  ]);
  return res[0].changes > 0;
}

export async function removeFromList(listId: number, workId: number): Promise<void> {
  await db().batch([
    { sql: `DELETE FROM custom_list_items WHERE list_id = ? AND work_id = ?`, params: [listId, workId] },
    { sql: `UPDATE custom_lists SET updated_at = datetime('now') WHERE id = ?`, params: [listId] },
  ]);
}

/** Persist a full ordering (from drag and drop) atomically. */
export async function reorderList(listId: number, orderedWorkIds: number[]): Promise<void> {
  await db().batch([
    ...orderedWorkIds.map((workId, position) => ({
      sql: `UPDATE custom_list_items SET position = ? WHERE list_id = ? AND work_id = ?`,
      params: [position, listId, workId],
    })),
    { sql: `UPDATE custom_lists SET updated_at = datetime('now') WHERE id = ?`, params: [listId] },
  ]);
}

export async function setItemNote(itemId: number, note: string | null): Promise<void> {
  await db().execute(`UPDATE custom_list_items SET note = ? WHERE id = ?`, [note?.trim() || null, itemId]);
}

export async function listsContaining(workId: number): Promise<number[]> {
  return (await db().query<{ list_id: number }>(`SELECT list_id FROM custom_list_items WHERE work_id = ?`, [workId])).map(
    (r) => r.list_id,
  );
}
