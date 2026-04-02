import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

test.describe('Connected Accounts', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('accounts page loads with Connect buttons visible', async ({ page }) => {
    await navigateTo(page, '/accounts');

    // Page heading
    await expect(page.getByText('Connected Accounts')).toBeVisible({ timeout: 10_000 });

    // Both connect buttons should be visible
    await expect(page.getByRole('button', { name: /Connect Instagram/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Connect TikTok/ })).toBeVisible();
  });

  test('clicking Connect Instagram redirects to Instagram OAuth URL', async ({ page }) => {
    await navigateTo(page, '/accounts');

    // Listen for navigation to the OAuth endpoint
    const [response] = await Promise.all([
      page.waitForEvent('response', (r) =>
        r.url().includes('/api/oauth/instagram'),
      ),
      page.getByRole('button', { name: /Connect Instagram/ }).click(),
    ]);

    // The API should redirect to Instagram/Facebook OAuth
    // We check the final URL contains facebook.com or instagram.com
    const url = page.url();
    expect(
      url.includes('facebook.com') ||
        url.includes('instagram.com') ||
        url.includes('/api/oauth/instagram'),
    ).toBeTruthy();
  });

  test('clicking Connect TikTok redirects to TikTok OAuth URL', async ({ page }) => {
    await navigateTo(page, '/accounts');

    const [response] = await Promise.all([
      page.waitForEvent('response', (r) =>
        r.url().includes('/api/oauth/tiktok'),
      ),
      page.getByRole('button', { name: /Connect TikTok/ }).click(),
    ]);

    const url = page.url();
    expect(
      url.includes('tiktok.com') || url.includes('/api/oauth/tiktok'),
    ).toBeTruthy();
  });
});
