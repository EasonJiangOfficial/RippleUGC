/**
 * Admin Security — route and API protection tests.
 *
 * The middleware at middleware.ts enforces:
 *   - Unauthenticated page requests to /admin → redirect to /login
 *   - Authenticated non-admin page requests to /admin → redirect to /dashboard
 *   - Unauthenticated API requests to /api/admin/* → 401
 *   - Authenticated non-admin API requests to /api/admin/* → 403
 *
 * The test user seeded in global-setup.ts has role=CREATOR and no adminRole,
 * so it serves as both the "no session" and "non-admin" scenario.
 */

import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD } from './helpers';

// ─── Unauthenticated (no session) ─────────────────────────────────────────

test.describe('Admin Security — unauthenticated', () => {
  // Signed-out by name: drop the suite-wide storage state for this block only.
  // The 'authenticated non-admin' describe below keeps it.
  test.use({ storageState: { cookies: [], origins: [] } });

  test('visiting /admin without a session redirects to /login', async ({ page }) => {
    await page.goto('/admin');

    // Middleware redirects to /login with callbackUrl query param
    await page.waitForURL('**/login**', { timeout: 15_000 });
    await expect(page).toHaveURL(/\/login/);
  });

  test('GET /api/admin/usage without a session returns 401', async ({ request }) => {
    const res = await request.get('/api/admin/usage');
    expect(res.status()).toBe(401);
  });
});

// ─── Authenticated non-admin (CREATOR role) ───────────────────────────────

test.describe('Admin Security — authenticated non-admin', () => {
  test.beforeEach(async ({ page }) => {
    // Log in as the standard CREATOR test user (no adminRole on token)
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('visiting /admin as non-admin redirects to /dashboard', async ({ page }) => {
    await page.goto('/admin');

    // Middleware redirects logged-in non-admins straight to /dashboard
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test('GET /api/admin/usage as non-admin returns 403', async ({ page, request }) => {
    // The request fixture does not share the browser session; use page.request
    // which does inherit cookies from the logged-in page context.
    const res = await page.request.get('/api/admin/usage');
    expect(res.status()).toBe(403);
  });
});
