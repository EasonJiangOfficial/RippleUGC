/**
 * Admin Panel — password gate tests.
 *
 * The admin page has TWO layers of auth:
 *   1. Middleware: JWT must contain adminRole === "ADMIN"
 *   2. Client-side: A password gate on the admin page itself
 *
 * Because the E2E test user is a CREATOR (no adminRole), these tests must be
 * skipped unless TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD env vars are set.
 * The admin-security.spec.ts file covers the middleware-level redirect tests.
 */

import { test, expect } from '@playwright/test';
import { ADMIN_PASSWORD, login } from './helpers';

const TEST_ADMIN_EMAIL = process.env.TEST_ADMIN_EMAIL || '';
const TEST_ADMIN_PASSWORD = process.env.TEST_ADMIN_PASSWORD || ADMIN_PASSWORD;

const canRunAdminTests = !!TEST_ADMIN_EMAIL && !!TEST_ADMIN_PASSWORD;

// Helper: log in as admin user and navigate to /admin
async function loginAsAdmin(page: import('@playwright/test').Page): Promise<void> {
  // The suite's default storage state is the seeded CREATOR, so clear it —
  // otherwise `login()` short-circuits on the already-signed-in check and the
  // admin never signs in at all.
  await login(page, TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD, '/dashboard', {
    clearCookies: true,
  });
}

test.describe('Admin Panel', () => {
  test.beforeEach(() => {
    test.skip(!canRunAdminTests, 'TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD not set — skipping');
  });

  test('admin page shows password gate', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin');

    // The password gate shows "Admin Panel" heading and a password input
    await expect(page.getByText('Admin Panel').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Enter admin password to continue')).toBeVisible();
    await expect(page.getByPlaceholder('Password')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Unlock' })).toBeVisible();
  });

  test('wrong password shows error', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin');

    await expect(page.getByPlaceholder('Password')).toBeVisible({ timeout: 10_000 });
    await page.getByPlaceholder('Password').fill('wrong-password-123');
    await page.getByRole('button', { name: 'Unlock' }).click();

    // Should show "Invalid password" error
    await expect(page.getByText('Invalid password')).toBeVisible({ timeout: 10_000 });
  });

  test('correct password unlocks dashboard', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin');

    await expect(page.getByPlaceholder('Password')).toBeVisible({ timeout: 10_000 });
    await page.getByPlaceholder('Password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Unlock' }).click();

    // After successful auth, the admin dashboard loads with stats/settings tabs
    await expect(page.getByText('Platform overview and site settings')).toBeVisible({
      timeout: 15_000,
    });

    // Tab switcher should be visible
    await expect(page.getByRole('button', { name: /Stats/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Settings/ })).toBeVisible();
  });

  test('settings tab loads with editable fields', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin');

    // Authenticate through password gate
    await expect(page.getByPlaceholder('Password')).toBeVisible({ timeout: 10_000 });
    await page.getByPlaceholder('Password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect(page.getByText('Platform overview and site settings')).toBeVisible({
      timeout: 15_000,
    });

    // Switch to Settings tab
    await page.getByRole('button', { name: /Settings/ }).click();

    // Settings should show "Site-Wide Settings" heading
    await expect(page.getByText('Site-Wide Settings')).toBeVisible({ timeout: 10_000 });

    // Should have a "Save Settings" button
    await expect(page.getByRole('button', { name: /Save Settings/ })).toBeVisible();
  });
});
