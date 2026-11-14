/**
 * Dev-only Vite middleware: lets the UI run in an ordinary browser against the
 * real local database (same SQL, same migrations, same image cache layout as
 * the Rust core). Never included in production builds.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Plugin } from "vite";

const ROOT = process.env.BOOKMARKED_DATA ?? join(homedir(), "Library", "Application Support", "app.bookmarked.desktop");
const MIGRATIONS = join(import.meta.dirname, "..", "db", "migrations");

type P = string | number | null;

function open(): DatabaseSync {
  for (const d of ["database", "covers", "authors", "backups"]) mkdirSync(join(ROOT, d), { recursive: true });
  const db = new DatabaseSync(join(ROOT, "database", "bookmarked.db"));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  const v = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort().forEach((f, i) => {
    if (i + 1 <= v) return;
    db.exec("BEGIN");
    db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
    db.exec(`PRAGMA user_version = ${i + 1}`);
    db.exec("COMMIT");
  });
  return db;
}

const fix = (ps: unknown[] = []) => ps.map((p) => (typeof p === "boolean" ? (p ? 1 : 0) : p)) as P[];

async function body(req: import("node:http").IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

function resolveImage(path: string): { file: string; url: string } | null {
  const [, kind, rest] = path.split("/");
  if ((kind === "cover" || kind === "olauthor") && /^\d+-[SML]$/.test(rest ?? "")) {
    const [id, size] = rest.split("-");
    return kind === "cover"
      ? { file: join(ROOT, "covers", `${id}-${size}.jpg`), url: `https://covers.openlibrary.org/b/id/${id}-${size}.jpg?default=false` }
      : { file: join(ROOT, "authors", `ol-${id}-${size}.jpg`), url: `https://covers.openlibrary.org/a/id/${id}-${size}.jpg?default=false` };
  }
  if (kind === "remote" && rest) {
    const url = Buffer.from(rest.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const host = new URL(url).host;
    if (!["upload.wikimedia.org", "thumb.wikimedia.org", "commons.wikimedia.org", "covers.openlibrary.org"].includes(host)) return null;
    let h = 0xcbf29ce484222325n;
    for (const b of Buffer.from(url)) h = ((h ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn;
    return { file: join(ROOT, "authors", `${h.toString(16).padStart(16, "0")}.img`), url };
  }
  return null;
}

export function devBackend(): Plugin {
  let db: DatabaseSync | null = null;
  const get = () => (db ??= open());
  return {
    name: "bookmarked-dev-backend",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/__dev/")) return next();
        const send = (status: number, payload: unknown, type = "application/json") => {
          res.statusCode = status;
          res.setHeader("content-type", type);
          res.end(type === "application/json" ? JSON.stringify(payload) : (payload as Buffer));
        };
        try {
          const path = req.url.slice("/__dev".length).split("?")[0];
          if (path.startsWith("/img/")) {
            const r = resolveImage(path.slice(4));
            if (!r) return send(400, "bad image path", "text/plain");
            if (existsSync(r.file)) return send(200, readFileSync(r.file), "image/jpeg");
            // BOOKMARKED_OFFLINE=1 simulates no network: uncached images fail like they would offline.
            if (process.env.BOOKMARKED_OFFLINE === "1") return send(404, "", "text/plain");
            if (existsSync(r.file + ".missing") && Date.now() - statSync(r.file + ".missing").mtimeMs < 7 * 864e5) return send(404, "", "text/plain");
            const resp = await fetch(r.url, { headers: { "user-agent": "Bookmarked/1.0 (personal desktop library)" } }).catch(() => null);
            if (resp?.ok) {
              const buf = Buffer.from(await resp.arrayBuffer());
              if (buf.length > 200) {
                writeFileSync(r.file, buf);
                return send(200, buf, resp.headers.get("content-type") ?? "image/jpeg");
              }
            }
            if (resp?.status === 404) writeFileSync(r.file + ".missing", "");
            return send(404, "", "text/plain");
          }
          const b = await body(req);
          const d = get();
          if (path === "/query") return send(200, d.prepare(b.sql).all(...fix(b.params)));
          if (path === "/execute") {
            const r = d.prepare(b.sql).run(...fix(b.params));
            return send(200, { changes: Number(r.changes), last_insert_id: Number(r.lastInsertRowid) });
          }
          if (path === "/batch") {
            d.exec("BEGIN");
            try {
              const out: { changes: number; last_insert_id: number }[] = [];
              for (const st of b.statements) {
                const ps = (st.params ?? []).map((p: any) => (p && typeof p === "object" && "$ref" in p ? out[p.$ref].last_insert_id : p));
                const r = d.prepare(st.sql).run(...fix(ps));
                out.push({ changes: Number(r.changes), last_insert_id: Number(r.lastInsertRowid) });
              }
              d.exec("COMMIT");
              return send(200, out);
            } catch (e) {
              d.exec("ROLLBACK");
              throw e;
            }
          }
          if (path === "/cmd/app_info") {
            const dbPath = join(ROOT, "database", "bookmarked.db");
            return send(200, {
              data_dir: ROOT, db_path: dbPath, db_size_bytes: statSync(dbPath).size, backups_dir: join(ROOT, "backups"),
              covers_dir: join(ROOT, "covers"), cover_cache_bytes: 0, schema_version: 1, version: "dev",
            });
          }
          if (path === "/cmd/list_backups") return send(200, []);
          if (path === "/cmd/report_ready") return send(200, 0);
          return send(404, `no dev handler for ${path}`, "text/plain");
        } catch (e) {
          return send(500, String((e as Error).message), "text/plain");
        }
      });
    },
  };
}
