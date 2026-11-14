import { randomBytes } from "node:crypto";
import { MongoMemoryServer } from "mongodb-memory-server";
import { afterAll } from "vitest";
import { openStore, type Store } from "../src/db.ts";

/** One in-memory MongoDB per test file; every test gets a fresh database. */
let server: Promise<MongoMemoryServer> | null = null;
const stores: Store[] = [];

export async function freshStore(): Promise<Store> {
  server ??= MongoMemoryServer.create();
  const uri = (await server).getUri();
  const store = await openStore(uri, `t_${randomBytes(6).toString("hex")}`);
  stores.push(store);
  return store;
}

afterAll(async () => {
  await Promise.all(stores.map((s) => s.db.dropDatabase().then(() => s.close()).catch(() => {})));
  if (server) await (await server).stop();
});
