import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';
import {
  connectAccountForTestUser,
  disconnectAccountForTestUser,
} from './helpers/connected-account';

test.describe('Finances', () => {
  // `/finances` is gated on the "accounts" onboarding step
  // (NAV_RULES["/finances"] = "accounts"), and app/finances/layout.tsx
  // redirects away server-side when it is incomplete — so without this the
  // three tests below assert about a page they never reach. Scoped here, and
  // removed again, rather than seeded globally: see the fixture's header for
  // why completing that step for every spec is not a safe shortcut.
  test.beforeAll(connectAccountForTestUser);
  test.afterAll(disconnectAccountForTestUser);

  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('finances page loads with heading and summary cards', async ({ page }) => {
    await navigateTo(page, '/finances');

    // Page heading
    await expect(page.getByRole('heading', { name: 'Finances' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Track your earnings across UGC deals.')).toBeVisible();

    // Summary stat cards. Scoped to the summary grid: a bare
    // getByText('This Month') is a substring, case-insensitive match and also
    // hits the EarningsCalendar's "This month" label plus three of its empty
    // states ("No videos this month", ...) — 5 elements, strict-mode violation.
    const summary = page.locator('[data-tutorial="earnings-summary"]');
    await expect(summary.getByText('Total Earned', { exact: true })).toBeVisible();
    await expect(summary.getByText('This Month', { exact: true })).toBeVisible();
    await expect(summary.getByText('Avg per Video', { exact: true })).toBeVisible();
    await expect(summary.getByText('Total Videos', { exact: true })).toBeVisible();
  });

  test('export CSV button is visible and clickable', async ({ page }) => {
    await navigateTo(page, '/finances');
    await page.waitForLoadState('networkidle');

    const exportBtn = page.getByRole('button', { name: /Export CSV/ });
    await expect(exportBtn).toBeVisible({ timeout: 10_000 });

    // Click should trigger a download (we just verify no error)
    // Set up download listener
    const downloadPromise = page.waitForEvent('download', { timeout: 5_000 }).catch(() => null);
    await exportBtn.click();
    // Download may or may not occur depending on data — just verify no crash
  });

  test('campaign filter dropdown works', async ({ page }) => {
    await navigateTo(page, '/finances');
    await page.waitForLoadState('networkidle');

    // The campaign filter button shows "All Campaigns" by default
    const filterBtn = page.getByRole('button', { name: /All UGC Deals/ });
    await expect(filterBtn).toBeVisible({ timeout: 10_000 });

    // Click to open dropdown
    await filterBtn.click();

    // Dropdown should show "All Campaigns" as an option
    await expect(
      page.locator('button').filter({ hasText: 'All UGC Deals' }).last(),
    ).toBeVisible();
  });
});
