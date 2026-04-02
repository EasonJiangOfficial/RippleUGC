import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

test.describe('Post Planner (/posts/create)', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('page header shows "Post Planner"', async ({ page }) => {
    await navigateTo(page, '/posts/create');

    await expect(
      page.getByRole('heading', { name: 'Post Planner' }),
    ).toBeVisible({ timeout: 10_000 });

    await expect(
      page.getByText('Plan your content calendar and schedule videos across platforms.'),
    ).toBeVisible();
  });

  test('planner section renders with day rows or empty state', async ({ page }) => {
    await navigateTo(page, '/posts/create');
    await page.waitForLoadState('networkidle');

    // The PostPlanner component is wrapped in [data-tutorial="post-planner"]
    const plannerContainer = page.locator('[data-tutorial="post-planner"]');
    await expect(plannerContainer).toBeVisible({ timeout: 10_000 });

    // Default view is "Day" — shows "Today" text
    // Or the empty-state message is shown (no campaigns with dailyVideos > 0)
    const todayLabel = plannerContainer.getByText('Today');
    const emptyState = plannerContainer.getByText('No campaigns with daily video targets.');

    const hasToday = await todayLabel.first().isVisible();
    const hasEmpty = await emptyState.isVisible();

    expect(hasToday || hasEmpty).toBe(true);
  });

  test('clicking a planner block opens the slideout panel', async ({ page }) => {
    await navigateTo(page, '/posts/create');
    await page.waitForLoadState('networkidle');

    const plannerContainer = page.locator('[data-tutorial="post-planner"]');
    await expect(plannerContainer).toBeVisible({ timeout: 10_000 });

    // Only proceed if there are active campaigns with planner blocks
    const plannerLegend = plannerContainer.getByText('7-day planner');
    const hasActiveCampaigns = await plannerLegend.isVisible();

    if (!hasActiveCampaigns) {
      test.skip();
      return;
    }

    // Click the first "+" add-slot button in the planner
    const addButton = plannerContainer.getByRole('button').first();
    await addButton.click();

    // The SlideoutPanel should now be open — it renders with title "New Post"
    await expect(page.getByText('New Post')).toBeVisible({ timeout: 5_000 });
  });

  test('slideout panel has script textarea, schedule input, and submit button', async ({
    page,
  }) => {
    await navigateTo(page, '/posts/create');
    await page.waitForLoadState('networkidle');

    const plannerContainer = page.locator('[data-tutorial="post-planner"]');
    const plannerLegend = plannerContainer.getByText('7-day planner');
    const hasActiveCampaigns = await plannerLegend.isVisible();

    if (!hasActiveCampaigns) {
      test.skip();
      return;
    }

    // Open the slideout by clicking the first planner block button
    await plannerContainer.getByRole('button').first().click();
    await expect(page.getByText('New Post')).toBeVisible({ timeout: 5_000 });

    // Script / Caption textarea
    await expect(
      page.getByPlaceholder('Write an engaging caption...'),
    ).toBeVisible();

    // datetime-local schedule input
    await expect(page.locator('input[type="datetime-local"]')).toBeVisible();

    // Submit button — "Schedule Post"
    await expect(
      page.getByRole('button', { name: 'Schedule Post' }),
    ).toBeVisible();
  });

  test('slideout closes via the X button', async ({ page }) => {
    await navigateTo(page, '/posts/create');
    await page.waitForLoadState('networkidle');

    const plannerContainer = page.locator('[data-tutorial="post-planner"]');
    const plannerLegend = plannerContainer.getByText('7-day planner');
    const hasActiveCampaigns = await plannerLegend.isVisible();

    if (!hasActiveCampaigns) {
      test.skip();
      return;
    }

    // Open slideout
    await plannerContainer.getByRole('button').first().click();
    await expect(page.getByText('New Post')).toBeVisible({ timeout: 5_000 });

    // Click the X close button in the panel header
    // SlideoutPanel renders a button containing the X icon — it is the only
    // button in the panel header area
    const closeButton = page
      .locator('.fixed.inset-y-0.right-0')
      .getByRole('button')
      .first();
    await closeButton.click();

    // Panel should no longer be visible
    await expect(page.getByText('New Post')).not.toBeVisible({ timeout: 5_000 });
  });

  test('slideout closes via backdrop click', async ({ page }) => {
    await navigateTo(page, '/posts/create');
    await page.waitForLoadState('networkidle');

    const plannerContainer = page.locator('[data-tutorial="post-planner"]');
    const plannerLegend = plannerContainer.getByText('7-day planner');
    const hasActiveCampaigns = await plannerLegend.isVisible();

    if (!hasActiveCampaigns) {
      test.skip();
      return;
    }

    // Open slideout
    await plannerContainer.getByRole('button').first().click();
    await expect(page.getByText('New Post')).toBeVisible({ timeout: 5_000 });

    // Click on the dark backdrop (fixed inset-0 bg-black/40 element)
    // It sits at z-50 behind the panel, occupying the left portion of screen
    await page.mouse.click(100, 300);

    await expect(page.getByText('New Post')).not.toBeVisible({ timeout: 5_000 });
  });

  test('"Manual Upload" divider is visible', async ({ page }) => {
    await navigateTo(page, '/posts/create');
    await page.waitForLoadState('networkidle');

    await expect(page.getByText('Manual Upload')).toBeVisible({ timeout: 10_000 });
  });

  test('"Batch Upload from Drive Folder" button is visible', async ({ page }) => {
    await navigateTo(page, '/posts/create');
    await page.waitForLoadState('networkidle');

    await expect(
      page.getByRole('button', { name: 'Batch Upload from Drive Folder' }),
    ).toBeVisible({ timeout: 10_000 });
  });
});
