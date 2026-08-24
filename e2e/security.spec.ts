import { test, expect } from '@playwright/test';

/**
 * Helper: dismiss Next.js dev error overlay if present, then wait for redirect.
 * In development mode, pages that make API calls without auth may trigger
 * runtime errors before the AppLayout redirect kicks in. The error overlay
 * blocks the redirect, so we dismiss it first.
 */
async function expectRedirectToLogin(page: import('@playwright/test').Page, path: string) {
  await page.goto(path);

  // Try to dismiss the Next.js error overlay (click the X button) if it appears
  try {
    const closeBtn = page.locator('[aria-label="Close"]').first();
    await closeBtn.click({ timeout: 3_000 });
  } catch {
    // No error overlay — proceed
  }

  // `**/login**`, NOT `**/login`. The app appends `?callbackUrl=<path>` so it
  // can return you where you were, and a glob without the trailing `**` cannot
  // match a query string — six tests in this file waited fifteen seconds for a
  // URL the app was never going to produce. The app is right; the glob was
  // wrong. e2e/admin-security.spec.ts already used the correct one.
  await page.waitForURL('**/login**', { timeout: 15_000 });
}

test.describe('Security — Unauthenticated access', () => {
  // This whole file exercises the signed-OUT paths, so it must not inherit the
  // suite-wide storage state from the `setup` project.
  test.use({ storageState: { cookies: [], origins: [] } });

  test('accessing /dashboard without auth redirects to login', async ({ page }) => {
    await page.goto('/dashboard');

    // The AppLayout redirects unauthenticated users to /login?callbackUrl=…
    await page.waitForURL('**/login**', { timeout: 15_000 });
    // Assert the sign-in FORM, not its heading. The heading was 'Welcome Back'
    // and is now 'Welcome back'; a password input is what a login page IS.
    await expect(page.locator('input[type="password"]')).toBeVisible();
  });

  test('accessing /posts without auth redirects to login', async ({ page }) => {
    await expectRedirectToLogin(page, '/posts');
  });

  test('accessing the accounts surface without auth redirects to login', async ({ page }) => {
    // /accounts the ROUTE is gone; its surface is a modal on the Auto
    // Poster, so this now guards that page's auth wall instead.
    await expectRedirectToLogin(page, '/posts/create?accounts=1');
  });

  test('accessing /campaigns without auth redirects to login', async ({ page }) => {
    await expectRedirectToLogin(page, '/campaigns');
  });

  test('accessing /finances without auth redirects to login', async ({ page }) => {
    await expectRedirectToLogin(page, '/finances');
  });

  test('accessing the planner without auth redirects to login', async ({ page }) => {
    // /calendar the ROUTE is gone (app/calendar no longer exists — a bare
    // GET now 404s, which is not an auth wall and never was one). The calendar
    // is a VIEW inside the Planner tab, so this guards that instead.
    await expectRedirectToLogin(page, '/posts/create?tab=planner');
  });

  test('API /api/posts without auth returns 401', async ({ request }) => {
    const res = await request.get('/api/posts');
    expect(res.status()).toBe(401);
  });

  test('API /api/campaigns without auth returns 401', async ({ request }) => {
    const res = await request.get('/api/campaigns');
    expect(res.status()).toBe(401);
  });

  test('API /api/accounts without auth returns 401', async ({ request }) => {
    const res = await request.get('/api/accounts');
    expect(res.status()).toBe(401);
  });

  test('API /api/dashboard without auth returns 401', async ({ request }) => {
    const res = await request.get('/api/dashboard');
    expect(res.status()).toBe(401);
  });

  test('API /api/admin without admin cookie returns 401', async ({ request }) => {
    const res = await request.get('/api/admin');
    expect(res.status()).toBe(401);
  });

  test('API /api/finances without auth returns 401', async ({ request }) => {
    const res = await request.get('/api/finances');
    expect(res.status()).toBe(401);
  });
});
