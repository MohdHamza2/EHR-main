// Database integration tests: `npm run test:db` against a migrated and seeded database whose name ends in
// _test or _e2e (or with ALLOW_DB_TESTS=1, as CI sets). They write data, so they refuse to run anywhere else.
import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";

if (existsSync(".env")) process.loadEnvFile(".env"); // variables already set (such as DATABASE_URL) win

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: { environment: "node", include: ["tests/db/**/*.test.ts"], fileParallelism: false, testTimeout: 30_000 },
});
