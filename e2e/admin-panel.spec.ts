/**
 * Admin Panel UI tests — requires an authenticated admin session.
 *
 * The admin panel at /admin is guarded by the middleware: users must have
 * adminRole === "ADMIN" in their JWT. Because the E2E test user is a CREATOR,
 * every test in this file is conditionally skipped unless the ADMIN_PASSWORD
 * env var is set.
 *
 * When ADMIN_PASSWORD is set, global-setup should also have seeded an admin
 * user whose credentials are provided via TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD.
 * The page itself no longer shows a password gate — access is entirely
 * middleware-based using the NextAuth session.
 *
 * Service cost card titles (from app/admin/page.tsx costCards array):
 *   S3 Storage | Stripe Revenue | Database | Redis Queue | SMTP / Email | Total Monthly Cost
 *
 * Section headings rendered after usageData loads:
 *   "Service & API Usage"  (h2)
 *   "Usage Over Time"      (h3)
 *   "Platform Breakdown"   (h3)
 *   "User Growth"          (h3)
 *   "Platform Analytics"   (h2 — the administration divider)
 */

import { test, expect } from '@playwright/test';
import { ADMIN_PASSWORD, login, navigateTo } from './helpers';

const TEST_ADMIN_EMAIL = process.env.TEST_ADMIN_EMAIL || '';
const TEST_ADMIN_PASSWORD = process.env.TEST_ADMIN_PASSWORD || ADMIN_PASSWORD;

// Helper: log in with admin credentials and navigate to /admin
async function adminLogin(page: import('@playwright/test').Page): Promise<void> {
  // The suite's default storage state is the seeded CREATOR, so clear it —
  // otherwise `login()` short-circuits on the already-signed-in check and the
  // admin never signs in at all.
  await login(page, TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD, '/dashboard', {
    clearCookies: true,
  });
  await page.goto('/admin');
  // Wait for the panel heading — confirms we are past the middleware guard
  await expect(page.getByText('Admin Panel').first()).toBeVisible({ timeout: 15_000 });
}

test.describe('Admin Panel UI', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(
      !TEST_ADMIN_PASSWORD || !TEST_ADMIN_EMAIL,
      'TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD not set — skipping admin panel UI tests',
    );
    await adminLogin(page);
  });

  // ── Page chrome ────────────────────────────────────────────────────────────

  test('page loads and shows the admin panel heading', async ({ page }) => {
    await expect(page.getByText('Admin Panel').first()).toBeVisible();
    await expect(page.getByText('Platform overview and site settings')).toBeVisible();
  });

  test('tab switcher shows Stats / Settings buttons', async ({ page }) => {
    await expect(page.getByRole('button', { name: /Stats/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Settings/ })).toBeVisible();
  });

  // ── Service & Usage section ────────────────────────────────────────────────

  test('Service & API Usage section heading is visible', async ({ page }) => {
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Service & API Usage')).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByText('Infrastructure costs, API calls, and growth metrics'),
    ).toBeVisible();
  });

  test('service cost cards are rendered after data loads', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    // Wait for at least one cost card to appear (indicates usageData loaded)
    await expect(page.getByText('S3 Storage')).toBeVisible({ timeout: 15_000 });

    // Verify all six cards
    await expect(page.getByText('S3 Storage')).toBeVisible();
    await expect(page.getByText('Stripe Revenue')).toBeVisible();
    await expect(page.getByText('Database')).toBeVisible();
    await expect(page.getByText('Redis Queue')).toBeVisible();
    await expect(page.getByText('SMTP / Email')).toBeVisible();
    await expect(page.getByText('Total Monthly Cost')).toBeVisible();
  });

  // ── Range toggle buttons ───────────────────────────────────────────────────

  test('range toggle buttons 7d / 30d / 90d are visible', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    const btn7d = page.getByRole('button', { name: '7d' });
    const btn30d = page.getByRole('button', { name: '30d' });
    const btn90d = page.getByRole('button', { name: '90d' });

    await expect(btn7d).toBeVisible({ timeout: 10_000 });
    await expect(btn30d).toBeVisible();
    await expect(btn90d).toBeVisible();
  });

  test('clicking a range toggle button changes active selection', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    // Default is 30d — switch to 7d
    const btn7d = page.getByRole('button', { name: '7d' });
    await btn7d.click();
    await expect(btn7d).toHaveClass(/bg-blue-600/, { timeout: 5_000 });

    // Switch to 90d
    const btn90d = page.getByRole('button', { name: '90d' });
    await btn90d.click();
    await expect(btn90d).toHaveClass(/bg-blue-600/, { timeout: 5_000 });
  });

  // ── Charts ─────────────────────────────────────────────────────────────────

  test('Usage Over Time chart section renders', async ({ page }) => {
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Usage Over Time')).toBeVisible({ timeout: 15_000 });
  });

  test('Platform Breakdown chart section renders', async ({ page }) => {
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Platform Breakdown')).toBeVisible({ timeout: 15_000 });
  });

  test('User Growth chart section renders', async ({ page }) => {
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('User Growth')).toBeVisible({ timeout: 15_000 });
  });

  // ── Administration divider ─────────────────────────────────────────────────

  test('Platform Analytics divider exists below the usage tracker', async ({ page }) => {
    await page.waitForLoadState('networkidle');
    // The divider heading reads "Platform Analytics" (h2) and sits below the charts
    await expect(page.getByText('Platform Analytics')).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByText('Detailed user, post, and engagement data'),
    ).toBeVisible();
  });
});
