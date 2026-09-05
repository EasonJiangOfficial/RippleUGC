import { defineConfig, devices } from '@playwright/test';
import {
  STORAGE_STATE,
  BRAND_STORAGE_STATE,
  CREATOR_STORAGE_STATE,
} from './e2e/helpers';
import { qaSealed } from './scripts/qa/guard/qa-worktree';

/** A sealed QA lane — keyed off the `.env.qa` at the repo root, not off
 *  QA_GUARD. A hunter who forgot `. scripts/qa/infra/env.sh` has no QA_GUARD,
 *  and that is precisely the shell this rail exists for. Inert everywhere
 *  else: no other checkout has a `.env.qa`. */
const QA_LANE = qaSealed();

/** Specs that run as the brand or the brand-linked creator, not as the
 *  suite's own creator — each gets its own project and its own storage
 *  state below. */
/**
 * ⛔ In the sealed V2 QA environment, BASE_URL is not optional.
 *
 * `npm run test:e2e` is a bare `playwright test`, and the default below is
 * http://localhost:3000 — the owner's RECORDING server. A hunter who exported a
 * lane DATABASE_URL and forgot `. scripts/qa/infra/env.sh` would have driven a
 * live tutorial session. It used to be conditional on QA_GUARD — which that
 * hunter does not have — so `env -u BASE_URL -u QA_GUARD npx playwright test
 * --list` listed the whole suite against :3000. It is now conditional on the
 * `.env.qa` at the repo root: still inert on v2/catchup and for the owner's own
 * `playwright test`, and armed in the shell that actually needed it.
 */
if (QA_LANE && !process.env.BASE_URL) {
  throw new Error(
    [
      "Playwright refused to start: this is a QA worktree (.env.qa is present) and BASE_URL is not set.",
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
    // ⛔ THE BROWSER CEILING, GIVEN A RAIL. The Playwright browser is a child
    // process with its own network stack — the node-side guard cannot reach
    // inside it, and a page in a "sealed" lane loaded https://example.com and
    // ran an in-page fetch against it, both 200. The cheapest real deny is the
    // browser's own proxy: point it at a dead loopback port and bypass
    // loopback, so the QA origin, the stub, MinIO and the app all work and
    // every other host fails with ERR_PROXY_CONNECTION_FAILED. QA lanes only.
    ...(QA_LANE
      ? { proxy: { server: 'http://127.0.0.1:1', bypass: 'localhost,127.0.0.1,::1,0.0.0.0' } }
      : {}),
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
