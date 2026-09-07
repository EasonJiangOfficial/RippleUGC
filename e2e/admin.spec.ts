/**
 * Admin Panel — the access gate.
 *
 * INVERTED (redesign unit 6.1). This file used to assert a client-side PASSWORD
 * GATE on /admin: a password input, an "Unlock" button, and an "Invalid
 * password" error. That gate was dead long before it was removed —
 * `handleLogin` POSTed to /api/admin, and that route exports GET and PATCH
 * only (the password-login endpoint was deleted when admin access moved to
 * `User.adminRole === "ADMIN"` over the normal NextAuth session; see the header
 * comment in app/api/admin/route.ts). Every submit 405'd and rendered "Invalid
 * password", so the form could not admit anyone and told everyone who tried
 * that their password was wrong.
 *
 * The assertions are therefore inverted rather than dropped: an ADMIN session
 * must land on the panel with NO password gate in the way, which is exactly the
 * regression to catch if someone re-adds the form. Middleware-level redirects
 * for non-admins stay in admin-security.spec.ts; the authenticated tab tour
 * stays in admin-panel.spec.ts.
 *
 * Still gated on TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD — the default E2E user
 * is a CREATOR and never reaches this page.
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

test.describe('Admin Panel access gate', () => {
  test.beforeEach(() => {
    test.skip(!canRunAdminTests, 'TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD not set — skipping');
  });

  test('an ADMIN session reaches the panel with no password gate', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin');

    await expect(page.getByText('Admin Panel').first()).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByText('Platform overview, site settings, and operations'),
    ).toBeVisible();

    // The retired gate, in all three of its parts. None may come back.
    await expect(page.getByPlaceholder('Password')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Unlock' })).toHaveCount(0);
    await expect(page.getByText('Invalid password')).toHaveCount(0);
  });

  test('the tab strip is present and switches to Settings', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin');

    const tabs = page.getByRole('tablist', { name: 'Admin sections' });
    await expect(tabs).toBeVisible({ timeout: 15_000 });
    await expect(tabs.getByRole('tab', { name: /Stats/ })).toBeVisible();

    await tabs.getByRole('tab', { name: /Settings/ }).click();
    await expect(page.getByRole('button', { name: /Save Settings/ })).toBeVisible({
      timeout: 10_000,
    });
  });
});
