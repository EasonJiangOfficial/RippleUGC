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

  await page.waitForURL('**/login', { timeout: 15_000 });
}

test.describe('Security — Unauthenticated access', () => {
  // This whole file exercises the signed-OUT paths, so it must not inherit the
  // suite-wide storage state from the `setup` project.
  test.use({ storageState: { cookies: [], origins: [] } });

  test('accessing /dashboard without auth redirects to login', async ({ page }) => {
    await page.goto('/dashboard');

    // The AppLayout redirects unauthenticated users to /login
    await page.waitForURL('**/login', { timeout: 15_000 });
    await expect(page.getByText('Welcome Back')).toBeVisible();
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

  test('accessing /calendar without auth redirects to login', async ({ page }) => {
    await expectRedirectToLogin(page, '/calendar');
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
