import { readFileSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';
import {
  STORAGE_STATE,
  BRAND_STORAGE_STATE,
  CREATOR_STORAGE_STATE,
} from './e2e/helpers';

/**
 * The URL of the dev server belonging to THIS checkout.
 *
 * ⚠️ THIS USED TO DEFAULT TO `http://localhost:3000` AND THAT DEFAULT LIES.
 * Every worktree on this machine runs its own `next dev`, and whichever one
 * booted first owns 3000 — so a run started from worktree B silently drove
 * worktree A's app and reported A's UI as B's failures. It is not a subtle
 * failure either: 14 specs failed against a tree whose code was never
 * touched, with real screenshots and real strict-mode violations, all of
 * which pass the moment the correct server is used. There is no signal in the
 * report that says which tree answered, which is what makes it expensive.
 *
 * `next dev` (Next 16) writes `.next/dev/lock` with the pid and appUrl of the
 * server serving THIS directory, and refuses to start a second one for the
 * same directory — so the lock is the authoritative answer, per checkout, for
 * free. Read it rather than guessing a port.
 *
 * Fail-closed: no lock, or a lock whose pid is gone, throws instead of
 * falling back to 3000. A run that cannot name its server has not proven
 * anything about this branch. `BASE_URL` still wins for a deliberate target
 * (a preview deploy, a production build on another port).
 */
function devServerURL(): string {
  if (process.env.BASE_URL) return process.env.BASE_URL;

  let lock: { pid?: number; appUrl?: string };
  try {
    lock = JSON.parse(readFileSync('.next/dev/lock', 'utf8'));
  } catch {
    throw new Error(
      'e2e refused to run: no .next/dev/lock in this checkout.\n' +
        '  Start this worktree\'s own server with `npm run dev`, or point the\n' +
        '  run somewhere deliberate with BASE_URL=http://localhost:PORT.\n' +
        '  Do NOT assume localhost:3000 — that is another worktree\'s app.',
    );
  }

  // A lock left behind by a killed server would send the whole suite at a
  // dead port and surface as ECONNREFUSED on every spec. Name the real cause.
  if (lock.pid) {
    try {
      process.kill(lock.pid, 0);
    } catch {
      throw new Error(
        `e2e refused to run: .next/dev/lock names pid ${lock.pid}, which is not running.\n` +
          '  The dev server for this checkout died. Restart it with `npm run dev`.',
      );
    }
  }

  if (!lock.appUrl) {
    throw new Error('e2e refused to run: .next/dev/lock has no appUrl.');
  }
  return lock.appUrl;
}

/** Specs that run as the brand or the brand-linked creator, not as the
 *  suite's own creator — each gets its own project and its own storage
 *  state below. */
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
    baseURL: devServerURL(),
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
