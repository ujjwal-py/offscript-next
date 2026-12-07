import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests for the Offscript app.
 *
 * They drive a real Next.js server against a real Postgres database, so the
 * database must be up and seeded before they run:
 *
 *   npm run docker:db      # Postgres on 127.0.0.1:5432
 *   npm run db:seed        # only needed on a fresh database
 *   npm run test:e2e
 *
 * Point them at an already-running stack (compose, staging, …) with
 * `PLAYWRIGHT_BASE_URL=https://… npm run test:e2e`; the dev server is then
 * not started. Tests create `e2e-…@offscript.dev` accounts and
 * `global-teardown.ts` removes them (posts, likes and uploaded images too).
 */
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
const isCI = Boolean(process.env.CI);
const hasExternalServer = Boolean(process.env.PLAYWRIGHT_BASE_URL);

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",

  // Tests share one database and an uncached dev server; running them one at
  // a time keeps like counts and the drafts list deterministic.
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },

  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report" }],
  ],

  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    // The first request to a route in `next dev` compiles it; give that room.
    navigationTimeout: 30_000,
    actionTimeout: 15_000,
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],

  webServer: hasExternalServer
    ? undefined
    : {
        command: "npm run dev",
        url: `${baseURL}/v1`,
        reuseExistingServer: !isCI,
        timeout: 180_000,
        stdout: "ignore",
        stderr: "pipe",
        // Keep the security upgrade nudge from exiting the dev server
        // mid-run (see next.config.ts).
        env: { OFFSCRIPT_DISABLE_UPGRADE_NUDGE: "1" },
      },
});
