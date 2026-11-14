import { defineConfig } from "vitest/config";
// Social and vault tests start an in-memory MongoDB for the server; give setup room.
export default defineConfig({ test: { include: ["tests/**/*.test.ts"], environment: "node", hookTimeout: 120_000, testTimeout: 60_000 } });
