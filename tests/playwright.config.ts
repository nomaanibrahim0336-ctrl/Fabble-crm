import { defineConfig, devices } from "@playwright/test";
import * as dotenv from "dotenv";
import path from "node:path";

dotenv.config({ path: path.resolve(__dirname, ".env") });

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000";

/**
 * Standalone config for the QA audit suite (tests/). Two projects:
 *  - "api": pure HTTP contract tests, no browser (fast, CI-friendly).
 *  - "e2e": real browser tests against the actual rendered UI, reusing the
 *    storage state produced by e2e/auth.setup.ts so specs don't each have
 *    to re-authenticate through the real /login page.
 *
 * This file and everything under tests/ is new -- nothing in apps/web or
 * packages/shared was read into or copied by this config.
 */
export default defineConfig({
  testDir: __dirname,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]],
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "api",
      testMatch: /api\/.*\.api\.spec\.ts/,
    },
    {
      name: "e2e-setup",
      testMatch: /e2e\/auth\.setup\.ts/,
    },
    {
      name: "e2e",
      testMatch: /e2e\/.*\.e2e\.spec\.ts/,
      dependencies: ["e2e-setup"],
      use: {
        ...devices["Desktop Chrome"],
        storageState: path.resolve(__dirname, ".auth/user.json"),
      },
    },
    // Cross-browser coverage for the same e2e specs. Opt-in via
    // `npm run test:e2e:cross-browser` rather than the default `test:e2e`
    // run, since most CI/dev setups only have Chromium installed --
    // `npx playwright install firefox webkit` is required first.
    {
      name: "e2e-firefox",
      testMatch: /e2e\/.*\.e2e\.spec\.ts/,
      dependencies: ["e2e-setup"],
      use: {
        ...devices["Desktop Firefox"],
        storageState: path.resolve(__dirname, ".auth/user.json"),
      },
    },
    {
      name: "e2e-webkit",
      testMatch: /e2e\/.*\.e2e\.spec\.ts/,
      dependencies: ["e2e-setup"],
      use: {
        ...devices["Desktop Safari"],
        storageState: path.resolve(__dirname, ".auth/user.json"),
      },
    },
  ],
});
