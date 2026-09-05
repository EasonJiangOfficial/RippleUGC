import { defineConfig, devices } from '@playwright/test';
import {
  STORAGE_STATE,
  BRAND_STORAGE_STATE,
  CREATOR_STORAGE_STATE,
} from './e2e/helpers';

/** Specs that run as the brand or the brand-linked creator, not as the
 *  suite's own creator — each gets its own project and its own storage
 *  state below. */
/**
 * ⛔ In the sealed V2 QA environment, BASE_URL is not optional.
 *
 * `npm run test:e2e` is a bare `playwright test`, and the default below is
 * http://localhost:3000 — the owner's RECORDING server. A hunter who exported a
 * lane DATABASE_URL and forgot `. scripts/qa/infra/env.sh` would have driven a
 * live tutorial session. This is conditional on QA_GUARD, so it is inert on
 * v2/catchup and for the owner's own `playwright test`.
 */
if (process.env.QA_GUARD && !process.env.BASE_URL) {
  throw new Error(
    [
      "Playwright refused to start: QA_GUARD is set but BASE_URL is not.",
      "",
      "  The default baseURL is http://localhost:3000 — the owner's recording server.",
      "  Run the sealed harness instead:  scripts/qa/infra/qa.sh playwright",
      "  (or export BASE_URL yourself; . scripts/qa/infra/env.sh already does).",
    ].join("\n"),
  );
}

const BRAND_SPECS = /e2e[/\\]brand[/\\].*\.spec\.ts$/;
const CREATOR_SPECS = /e2e[/\\]creator[/\\].*\.spec\.ts$/;

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: 'html',
  use: {
    baseURL: process.env.BASE_URL || 'http://localhost:3000',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    // Signs in ONCE and saves the browser state. `auth.setup.ts` is not a
    // `.spec.ts`, so the default testMatch never picks it up as an ordinary
    // test — only this project runs it.
    { name: 'setup', testMatch: /auth\.setup\.ts$/ },
    { name: 'setup-brand', testMatch: /auth-brand\.setup\.ts$/ },
    { name: 'setup-creator', testMatch: /auth-creator\.setup\.ts$/ },
    {
      name: 'chromium',
      // The brand and creator directories are their OWN projects below, with
      // their own identities. Without this they would also run here as the
      // suite's creator and fail on every brand page.
      testIgnore: [BRAND_SPECS, CREATOR_SPECS],
      // Every spec starts already authenticated. Signing in per-spec blew
      // through the 10-per-15-minutes limit in lib/auth/credentials.ts after
      // the tenth test and failed the rest of the run — see e2e/auth.setup.ts.
      use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
      dependencies: ['setup'],
    },
    {
      name: 'brand',
      testMatch: BRAND_SPECS,
      use: { ...devices['Desktop Chrome'], storageState: BRAND_STORAGE_STATE },
      dependencies: ['setup-brand'],
    },
    {
      name: 'creator',
      testMatch: CREATOR_SPECS,
      use: { ...devices['Desktop Chrome'], storageState: CREATOR_STORAGE_STATE },
      dependencies: ['setup-creator'],
    },
  ],
});
