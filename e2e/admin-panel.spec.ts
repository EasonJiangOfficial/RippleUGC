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
import { ADMIN_PASSWORD } from './helpers';
import { assertAdminSession } from './helpers/admin';

const TEST_ADMIN_EMAIL = process.env.TEST_ADMIN_EMAIL || '';
const TEST_ADMIN_PASSWORD = process.env.TEST_ADMIN_PASSWORD || ADMIN_PASSWORD;

// Helper: log in with admin credentials and navigate to /admin
async function adminLogin(page: import('@playwright/test').Page): Promise<void> {
  await assertAdminSession(page);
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
    await expect(page.getByText('Platform overview, site settings, and operations')).toBeVisible();
  });

  test('tab switcher shows Stats / Settings buttons', async ({ page }) => {
    await expect(page.getByRole('tab', { name: /Stats/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Settings/ })).toBeVisible();
  });

  // 2026-10-23: the Credit Calculator tab is retired (plans grant no credits).
  test('Escrow loads as an admin tab', async ({ page }) => {
    const escrowResponse = page.waitForResponse((response) =>
      response.url().endsWith('/api/admin/escrow'),
    );
    await page.getByRole('tab', { name: 'Escrow' }).click();
    expect((await escrowResponse).status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'Escrow' })).toBeVisible();
  });

  // ── Service & Usage section ────────────────────────────────────────────────

  test('Service & API Usage section heading is visible', async ({ page }) => {
    await expect(page.getByText('Service & API Usage')).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByText('Infrastructure costs, API calls, and growth metrics'),
    ).toBeVisible();
  });

  test('service cost cards are rendered after data loads', async ({ page }) => {

    // Wait for at least one cost card to appear (indicates usageData loaded)
    await expect(page.getByText('S3 Storage')).toBeVisible({ timeout: 15_000 });

    // Verify all six cards
    await expect(page.getByText('S3 Storage')).toBeVisible();
    await expect(page.getByText('Stripe Revenue (est.)', { exact: true })).toBeVisible();
    await expect(page.getByText('Database', { exact: true })).toBeVisible();
    await expect(page.getByText('Redis Queue')).toBeVisible();
    await expect(page.getByText('SMTP / Email')).toBeVisible();
    await expect(page.getByText('Total Monthly Cost')).toBeVisible();
  });

  // ── Range toggle buttons ───────────────────────────────────────────────────

  test('range toggle buttons 7d / 30d / 90d are visible', async ({ page }) => {

    const btn7d = page.getByRole('button', { name: '7d' });
    const btn30d = page.getByRole('button', { name: '30d' });
    const btn90d = page.getByRole('button', { name: '90d' });

    await expect(btn7d).toBeVisible({ timeout: 10_000 });
    await expect(btn30d).toBeVisible();
    await expect(btn90d).toBeVisible();
  });

  test('clicking a range toggle button changes active selection', async ({ page }) => {

    // Default is 30d — switch to 7d
    const btn7d = page.getByRole('button', { name: '7d' });
    const first = page.waitForResponse(response => response.url().endsWith('/api/admin/usage?range=7') && response.status() === 200);
    await btn7d.click();
    await first;
    await expect(page.getByText('Last 7d', { exact: true })).toBeVisible();

    // Switch to 90d
    const btn90d = page.getByRole('button', { name: '90d' });
    const second = page.waitForResponse(response => response.url().endsWith('/api/admin/usage?range=90') && response.status() === 200);
    await btn90d.click();
    await second;
    await expect(page.getByText('Last 90d', { exact: true })).toBeVisible();
  });

  // ── Charts ─────────────────────────────────────────────────────────────────

  test('Usage Over Time chart section renders', async ({ page }) => {
    await expect(page.getByText('Usage Over Time')).toBeVisible({ timeout: 15_000 });
  });

  test('Platform Breakdown chart section renders', async ({ page }) => {
    await expect(page.getByText('Platform Breakdown')).toBeVisible({ timeout: 15_000 });
  });

  test('User Growth chart section renders', async ({ page }) => {
    await expect(page.getByText('User Growth')).toBeVisible({ timeout: 15_000 });
  });

  // ── Administration divider ─────────────────────────────────────────────────

  test('Platform Analytics divider exists below the usage tracker', async ({ page }) => {
    // The divider heading reads "Platform Analytics" (h2) and sits below the charts
    await expect(page.getByText('Platform Analytics')).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByText('Detailed user, post, and engagement data'),
    ).toBeVisible();
  });

  // Production 2026-11-14: "Save site settings" wrote the row, but the tab kept
  // saying "Unsaved site settings" because the server's new updatedAt made the
  // form look edited. A save must read as saved.
  test('saving site settings reads as saved, not unsaved', async ({ page }, testInfo) => {
    await page.goto('/admin?tab=settings');
    const save = page.getByRole('button', { name: 'Save site settings' });
    await expect(save).toBeVisible({ timeout: 30_000 });
    const pick = async (label: string) => {
      await page.locator('#admin-mcp-connector-mode').click();
      await page.getByRole('option', { name: label }).click();
    };
    await pick('Admins only');
    await expect(page.getByText('Unsaved site settings')).toBeVisible();
    await save.click();
    await expect(page.getByText('Site settings saved')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Unsaved site settings')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('admin-settings-saved.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('admin-settings-saved-390.png') });
    await page.setViewportSize({ width: 1280, height: 720 });
    // Leave the lane as it was.
    await pick('Off');
    await save.click();
    await expect(page.getByText('Site settings saved')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Unsaved site settings')).toHaveCount(0);
  });
});
