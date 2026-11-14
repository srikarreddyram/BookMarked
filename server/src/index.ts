import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { openStore } from "./db.ts";

const URI = process.env.MONGODB_URI;
const DB_NAME = process.env.MONGODB_DB ?? "bookmarked";
const PORT = Number(process.env.PORT ?? 8787);
const ORIGINS = process.env.ALLOWED_ORIGINS?.split(",").map((s) => s.trim());

if (!URI) {
  console.error("MONGODB_URI is not set. Example: mongodb+srv://user:pass@cluster.example.mongodb.net/?retryWrites=true&w=majority");
  process.exit(1);
}

const store = await openStore(URI, DB_NAME);
const app = createApp(store, { origins: ORIGINS });

serve({ fetch: app.fetch, port: PORT, hostname: process.env.HOST ?? "0.0.0.0" }, (info) => {
  console.log(`Bookmarked server listening on :${info.port} (MongoDB database "${DB_NAME}")`);
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    store.close().finally(() => process.exit(0));
  });
}
