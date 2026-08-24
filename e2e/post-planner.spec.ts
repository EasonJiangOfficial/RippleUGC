import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

/**
 * The Auto Poster redesign renamed nothing (D4 — the page is still "Auto
 * Poster") but reshaped everything around it: TWO tabs, `New video` default,
 * the planner behind `?tab=planner`, and no subtitle. These specs were already
 * stale before the redesign (they asserted a "Post Planner" heading that had
 * been renamed); they are updated here rather than dropped.
 */
const PLANNER_URL = '/posts/create?tab=planner';

test.describe('Auto Poster (/posts/create)', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('page header shows "Auto Poster" and NO subtitle', async ({ page }) => {
    await navigateTo(page, '/posts/create');

    await expect(
      page.getByRole('heading', { name: 'Auto Poster' }),
    ).toBeVisible({ timeout: 10_000 });

    // The subtitle was removed — "auto poster is pretty self-explanatory".
    await expect(
      page.getByText('Plan your content calendar and schedule videos across platforms.'),
    ).toHaveCount(0);
  });

  test('opens on the New video tab, with only two tabs', async ({ page }) => {
    await navigateTo(page, '/posts/create');
    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(2);
    await expect(page.getByRole('tab', { name: 'New video' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  test('planner section renders with day rows or empty state', async ({ page }) => {
    await navigateTo(page, PLANNER_URL);
    await page.waitForLoadState('networkidle');

    // The PostPlanner component is wrapped in [data-tutorial="post-planner"]
    const plannerContainer = page.locator('[data-tutorial="post-planner"]');
    await expect(plannerContainer).toBeVisible({ timeout: 10_000 });

    // Default view is "Day" — shows "Today" text
    // Or the empty-state message is shown (no campaigns with dailyVideos > 0)
    const todayLabel = plannerContainer.getByText('Today');
    const emptyState = plannerContainer.getByText('No UGC deals with daily video targets.');

    const hasToday = await todayLabel.first().isVisible();
    const hasEmpty = await emptyState.isVisible();

    expect(hasToday || hasEmpty).toBe(true);
  });

  test('clicking a planner block opens the slideout panel', async ({ page }) => {
    await navigateTo(page, PLANNER_URL);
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
    await navigateTo(page, PLANNER_URL);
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

    // Schedule control. NOT `input[type="datetime-local"]` any more: every
    // native date/time input in the app was retired (PR #1466) in favour of
    // `components/ui/DateTimePicker`, which renders a button opening a
    // calendar popover. `__tests__/no-native-date-inputs.guard.test.ts` keeps
    // it that way, so asserting the native input would demand a control the
    // codebase deliberately no longer has.
    //
    // `aria-haspopup="dialog"` is what the trigger IS, not what it says — the
    // same selector rule as e2e/helpers.ts#login.
    await expect(
      page.locator('button[aria-haspopup="dialog"]').first(),
    ).toBeVisible();

    // Submit button — "Schedule Post"
    await expect(
      page.getByRole('button', { name: 'Schedule Post' }),
    ).toBeVisible();
  });

  test('slideout closes via the X button', async ({ page }) => {
    await navigateTo(page, PLANNER_URL);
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
    await navigateTo(page, PLANNER_URL);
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
    await navigateTo(page, PLANNER_URL);
    await page.waitForLoadState('networkidle');

    await expect(page.getByText('Manual Upload')).toBeVisible({ timeout: 10_000 });
  });

  test('"Batch Upload from Drive Folder" button is visible', async ({ page }) => {
    await navigateTo(page, PLANNER_URL);
    await page.waitForLoadState('networkidle');

    await expect(
      page.getByRole('button', { name: 'Batch Upload from Drive Folder' }),
    ).toBeVisible({ timeout: 10_000 });
  });
});
