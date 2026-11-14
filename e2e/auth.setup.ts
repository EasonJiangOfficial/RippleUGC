/**
 * ONE real sign-in for the whole suite.
 *
 * ⚠️ WHY THIS EXISTS: `lib/auth/credentials.ts:76` rate-limits
 * `login:<email>` to 10 attempts per 15 minutes. The suite runs 82 tests and
 * almost every spec signed in again in its own `beforeEach`, so the run
 * poisoned its own bucket after the tenth test and every remaining spec was
 * handed "Too many attempts. Please try again later." on the login page.
 *
 * That failure is invisible from inside a spec — it reads as a navigation
 * timeout, not as a rate limit — so it looked exactly like a broken selector
 * and stayed misdiagnosed. Measured: 5 passed, 63 failed, and 54 of those
 * failures were one wait for a page the app was never going to serve.
 *
 * Signing in once and reusing the storage state fixes it at the root: the
 * suite now spends ONE of those ten attempts, and the other 81 tests start
 * already authenticated. It is also much faster than 82 sign-ins.
 *
 * Specs that must start signed OUT opt out with
 * `test.use({ storageState: { cookies: [], origins: [] } })` — see
 * e2e/auth.spec.ts, e2e/security.spec.ts and the unauthenticated half of
 * e2e/admin-security.spec.ts.
 *
 * On a fresh lane the creator's roadmap is unfinished, so sign-in lands on
 * /roadmap, not /dashboard. Accept either, finish the roadmap, then prove
 * /dashboard opens before saving the state (see CREATOR_SIGNED_IN_URL).
 */
import { test as setup } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, STORAGE_STATE } from './helpers';
import { completeCreatorSetup, CREATOR_SIGNED_IN_URL, expectDashboardOpen } from './helpers/onboarding';

setup('authenticate once for the whole suite', async ({ page }) => {
  await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD, '/dashboard', {
    expectURL: CREATOR_SIGNED_IN_URL,
  });
  await completeCreatorSetup(page);
  await expectDashboardOpen(page);
  await page.context().storageState({ path: STORAGE_STATE });
});
