import { serve } from "@hono/node-server";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";

const DB_PATH = process.env.BOOKMARKED_SERVER_DB ?? "./data/bookmarked-server.db";
const PORT = Number(process.env.PORT ?? 8787);
const ORIGINS = process.env.ALLOWED_ORIGINS?.split(",").map((s) => s.trim());

mkdirSync(dirname(DB_PATH), { recursive: true });
const db = openDb(DB_PATH);
const app = createApp(db, { origins: ORIGINS });

// Expire old sessions hourly.
setInterval(() => db.prepare(`DELETE FROM sessions WHERE expires_at < datetime('now')`).run(), 3600_000).unref();

serve({ fetch: app.fetch, port: PORT, hostname: process.env.HOST ?? "0.0.0.0" }, (info) => {
  console.log(`Bookmarked server listening on http://${info.address}:${info.port} (db: ${DB_PATH})`);
});
