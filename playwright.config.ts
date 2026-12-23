// Browser tests. Run them with `npm run test:e2e`, which prepares a throwaway database and server first (scripts/e2e.mjs).
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1, // the tests share one database and follow one another's work
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "test-results/report" }]],
  outputDir: "test-results/artifacts",
  use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3187", channel: "chrome", screenshot: "only-on-failure", trace: "retain-on-failure" },
  projects: [{ name: "setup", testMatch: /auth\.setup\.ts/ }, { name: "app", dependencies: ["setup"], testMatch: /\.spec\.ts/ }],
});
