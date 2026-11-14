// Runs maintenance scripts (bench, demo seed) with the same TS resolution as the app.
import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["scripts/**/*.task.ts"], environment: "node", testTimeout: 600_000, reporters: ["dot"] } });
