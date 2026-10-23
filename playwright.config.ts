import { defineConfig, devices } from '@playwright/test';
import {
  STORAGE_STATE,
  ADMIN_STORAGE_STATE,
  BRAND_STORAGE_STATE,
  CREATOR_STORAGE_STATE,
} from './e2e/helpers';
import { createRequire } from 'node:module';
import path from 'node:path';
import { qaSealed, qaWorktreeRoot } from './scripts/qa/guard/qa-worktree';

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
/** The sealed origin this lane may drive. `env.sh` derives it from QA_PORT
 *  (3100 by default) and refuses QA_PORT=3000 outright. */
const QA_ORIGIN = (process.env.QA_ORIGIN?.trim() || 'http://localhost:3100').replace(/\/+$/, '');

/**
 * ⛔ ROUND 3: THE CHECK IS ON THE VALUE, NOT ON PRESENCE.
 *
 * Round 2 closed the "BASE_URL unset" shape and left the "BASE_URL set to the
 * owner's server" shape wide open, which is the shape a hunter actually
 * produces (a copied command, a stale export). Measured in a FULLY SEALED
 * shell: `. scripts/qa/infra/env.sh && BASE_URL=http://localhost:3000 npx
 * playwright test --list` -> `Total: 163 tests in 31 files`, aimed at the
 * owner's live recording session. BASE_URL is the one variable that aims the
 * browser, so it must EQUAL the lane origin — nothing else is a QA target.
 */
/**
 * ⛔ ROUND 4: THE CONFIG ASSERTED THE TARGET AND NEVER THE RAILS.
 *
 * A caller's `NODE_OPTIONS=…` prefix REPLACES the `--require` the guard lives
 * in, and this file's only job was BASE_URL — so a sealed shell with a heap
 * flag on the front ran the whole suite with a correct target and NO egress
 * guard. `vitest.setup.ts` already loads the guard itself for exactly this
 * reason; this is the same three lines. Tree-keyed, so it is inert in every
 * other checkout.
 */
if (QA_LANE && !(globalThis as { __qaPreflightInstalled?: boolean }).__qaPreflightInstalled) {
  const previous = process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS;
  process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS = '1';
  // ⛔ ROUND 5: NOT `createRequire(import.meta.url)`. Playwright transpiles this
  // file and loads the result as CommonJS (package.json declares no
  // `"type": "module"`), where `import.meta` is a PARSE error — so this whole
  // config threw `SyntaxError: Cannot use 'import.meta' outside a module` and
  // `qa.sh playwright --list` listed nothing at all. An absolute path derived
  // from the worktree root works in both module systems.
  const guardPath = path.join(
    qaWorktreeRoot() ?? process.cwd(),
    'scripts/qa/guard/qa-preflight.cjs',
  );
  const guard = createRequire(guardPath)(guardPath);
  if (previous === undefined) delete process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS;
  else process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS = previous;

  const violations: string[] = guard.environmentViolations(process.env);
  if (violations.length > 0) {
    throw new Error(
      [
        'Playwright refused to start: this is a sealed QA worktree and the environment is not the sealed one.',
        '',
        ...violations.map((v: string) => `  ${v}`),
        '',
        '  Run it through the one door:  scripts/qa/infra/qa.sh playwright',
      ].join('\n'),
    );
  }
  guard.installEgressGuard();
}

if (QA_LANE && process.env.BASE_URL !== QA_ORIGIN) {
  throw new Error(
    [
      `Playwright refused to start: this is a QA worktree (.env.qa is present) and BASE_URL is ${
        process.env.BASE_URL ? `"${process.env.BASE_URL}"` : 'not set'
      }, not the sealed lane origin "${QA_ORIGIN}".`,
      '',
      '  The default baseURL is http://localhost:3000 — the owner\'s recording server, which',
      '  is a DENIED destination for every process in this environment.',
      '  Run the sealed harness instead:  scripts/qa/infra/qa.sh playwright',
      '  (or export BASE_URL yourself; . scripts/qa/infra/env.sh already does).',
      '  A second sealed stack sets its own port:  QA_PORT=3200 . scripts/qa/infra/env.sh',
    ].join('\n'),
  );
}

const ADMIN_SPECS = /e2e[/\\]admin(?:-panel)?\.spec\.ts$/;
const HAS_ADMIN = Boolean(process.env.TEST_ADMIN_EMAIL && (process.env.TEST_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD));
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
    baseURL: QA_LANE ? QA_ORIGIN : process.env.BASE_URL || 'http://localhost:3000',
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
    { name: 'setup-admin', testMatch: /auth-admin\.setup\.ts$/ },
    { name: 'setup-brand', testMatch: /auth-brand\.setup\.ts$/ },
    { name: 'setup-creator', testMatch: /auth-creator\.setup\.ts$/ },
    {
      name: 'chromium',
      // The brand and creator directories are their OWN projects below, with
      // their own identities. Without this they would also run here as the
      // suite's creator and fail on every brand page.
      testIgnore: [BRAND_SPECS, CREATOR_SPECS, ADMIN_SPECS],
      // Every spec starts already authenticated. Signing in per-spec blew
      // through the 10-per-15-minutes limit in lib/auth/credentials.ts after
      // the tenth test and failed the rest of the run — see e2e/auth.setup.ts.
      use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
      dependencies: ['setup'],
    },
    {
      name: 'admin',
      testMatch: ADMIN_SPECS,
      use: { ...devices['Desktop Chrome'], ...(HAS_ADMIN ? { storageState: ADMIN_STORAGE_STATE } : {}) },
      dependencies: ['setup-admin'],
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
