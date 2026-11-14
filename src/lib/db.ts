/**
 * Database access abstraction. In the app every call goes over Tauri IPC to the
 * Rust core (single writer + reader connection). In tests the same interface is
 * implemented on Node's built-in SQLite with the real migrations, so repository
 * SQL is exercised exactly as shipped.
 */
export type SqlParam = string | number | null | boolean | { $ref: number };

export interface ExecResult {
  changes: number;
  last_insert_id: number;
}

export interface Statement {
  sql: string;
  params?: SqlParam[];
}

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  execute(sql: string, params?: SqlParam[]): Promise<ExecResult>;
  /** Atomic. `{ $ref: n }` params resolve to statement n's last_insert_id. */
  batch(statements: Statement[]): Promise<ExecResult[]>;
}

let current: Db | null = null;

export function setDb(db: Db): void {
  current = db;
}

export function db(): Db {
  if (!current) throw new Error("Database not initialised");
  return current;
}

export async function one<T>(sql: string, params?: SqlParam[]): Promise<T | undefined> {
  const rows = await db().query<T>(sql, params);
  return rows[0];
}

export async function scalar<T = number>(sql: string, params?: SqlParam[]): Promise<T> {
  const row = await one<Record<string, T>>(sql, params);
  return row ? (Object.values(row)[0] as T) : (undefined as T);
}

export function tauriDb(invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>): Db {
  return {
    query: (sql, params) => invoke("db_query", { sql, params: params ?? [] }) as Promise<never>,
    execute: (sql, params) => invoke("db_execute", { sql, params: params ?? [] }) as Promise<ExecResult>,
    batch: (statements) => invoke("db_batch", { statements }) as Promise<ExecResult[]>,
  };
}

/** `?, ?, ?` for IN clauses. */
export const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");
