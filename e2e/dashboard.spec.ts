import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

test.describe('Dashboard', () => {
  test.beforeEach(async ({ page }) => {
    // Mark tutorial as completed to prevent overlay from blocking tests
    await page.addInitScript(() => {
      localStorage.setItem('tutorial-completed', 'true');
      localStorage.setItem('tutorial-dashboard-completed', 'true');
    });
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('dashboard page loads with greeting banner', async ({ page }) => {
    await expect(
      page.getByText(/Good (morning|afternoon|evening)/),
    ).toBeVisible({ timeout: 10_000 });

    await expect(
      page.getByText("Here's your content performance at a glance."),
    ).toBeVisible();
  });

  test('dashboard shows metric stat cards', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    await expect(page.getByText('Total Posted')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Scheduled', { exact: true })).toBeVisible();
    await expect(page.getByText('Total Views').first()).toBeVisible();
    await expect(page.getByText('Earnings', { exact: true })).toBeVisible();
    await expect(page.getByText('This Week')).toBeVisible();
    await expect(page.getByText('Failed')).toBeVisible();
  });

  test('Views by Campaign section renders with range toggle buttons', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    // Section heading is visible
    await expect(page.getByText('Views by UGC Deal')).toBeVisible({ timeout: 10_000 });

    // The three range toggle buttons are present
    const btn7d = page.getByRole('button', { name: '7d' });
    const btn30d = page.getByRole('button', { name: '30d' });
    const btn90d = page.getByRole('button', { name: '90d' });

    await expect(btn7d).toBeVisible();
    await expect(btn30d).toBeVisible();
    await expect(btn90d).toBeVisible();
  });

  test('Views by Campaign range toggle changes active button', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    await expect(page.getByText('Views by UGC Deal')).toBeVisible({ timeout: 10_000 });

    // Default active range is 30d — click 7d and check it becomes active (blue bg)
    const btn7d = page.getByRole('button', { name: '7d' });
    await btn7d.click();

    // After click, the button should have blue styling (bg-blue-600 class)
    await expect(btn7d).toHaveClass(/bg-blue-600/, { timeout: 5_000 });

    // Click 90d
    const btn90d = page.getByRole('button', { name: '90d' });
    await btn90d.click();
    await expect(btn90d).toHaveClass(/bg-blue-600/, { timeout: 5_000 });
  });

  test('Recent Activity section is visible', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    await expect(page.getByText('Recent Activity')).toBeVisible({ timeout: 10_000 });
  });

  test('Recent Activity section shows PostCards or empty state', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    await expect(page.getByText('Recent Activity')).toBeVisible({ timeout: 10_000 });

    // Either the empty state message or at least one post card is rendered.
    // The empty state text appears when recentPosts.length === 0.
    const emptyState = page.getByText('No recent posts found. Schedule your first post!');
    const hasEmpty = await emptyState.isVisible();

    if (!hasEmpty) {
      // If there are posts, at least one PostCard container should exist.
      // PostCards render inside the "space-y-3" container under Recent Activity.
      const activitySection = page
        .locator('[data-tutorial="recent-activity"]');
      await expect(activitySection).toBeVisible();

      // At least one child element exists in the posts list
      const postItems = activitySection.locator('.space-y-3 > *');
      await expect(postItems.first()).toBeVisible();
    } else {
      await expect(emptyState).toBeVisible();
    }
  });

  // The tutorial system is now server-driven: AppLayout checks user.onboardingCompleted
  // and whether the user has any campaigns. The old test that removed a localStorage key
  // to trigger the tutorial no longer works because the test user already has
  // onboardingCompleted=true and existing campaigns in the database.
  test.skip('tutorial overlay starts for first-time users (server-driven)', async () => {
    // This test would require a fresh user with onboardingCompleted=false
    // and zero campaigns — not feasible in the shared E2E test user.
  });

  test('tutorial overlay does not appear when already completed', async ({ page }) => {
    // Mark the tutorial as completed before navigating
    await page.addInitScript(() => {
      localStorage.setItem('tutorial-completed', 'true');
      localStorage.setItem('tutorial-dashboard-completed', 'true');
    });

    await navigateTo(page, '/dashboard');
    await page.waitForLoadState('networkidle');

    // driver.js overlay should NOT appear
    const driverPopover = page.locator('.driver-popover');
    await expect(driverPopover).not.toBeVisible({ timeout: 3_000 });
  });

  test('quick action links are visible', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    await expect(page.getByText('Create Post').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Campaigns').first()).toBeVisible();
    await expect(page.getByText('Accounts').first()).toBeVisible();
  });
});
