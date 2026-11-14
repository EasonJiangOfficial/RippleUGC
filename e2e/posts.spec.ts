import { seedPlannerFixture, cleanupPlannerFixture } from './helpers/planner-fixture';
import { test, expect } from '@playwright/test';
import {
  login,
  openPlannerSlideout,
  TEST_USER_EMAIL,
  TEST_USER_PASSWORD,
  navigateTo,
} from './helpers';

/**
 * ⚠️ THE POST FORM IS NO LONGER A PAGE.
 *
 * These specs used to scroll down /posts/create to a standalone "Manual
 * Upload" block — Video Asset, Post Details, Schedule Time, Campaign, Schedule
 * Post. None of those strings exist under app/ or components/ any more. The
 * form moved into `components/posts/PlannerSlideout`, opened from a Planner
 * row (see `openPlannerSlideout`), and /posts/create's own first screen is now
 * a chooser ("What are you making?") into a multi-step composer.
 *
 * `/posts` is likewise gone: app/posts/page.tsx is a bare
 * `redirect("/posts/create")`, so the "Your Drops" list and its ALL /
 * SCHEDULED / PUBLISHED / FAILED filter row are the Planner tab now.
 */

test.beforeAll(seedPlannerFixture);
test.afterAll(cleanupPlannerFixture);

test.describe('Post Scheduling', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('the post form loads with all its sections', async ({ page }) => {
    await navigateTo(page, '/posts/create');
    await expect(
      page.getByRole('heading', { name: 'Auto Poster' }),
    ).toBeVisible({ timeout: 10_000 });

    expect(await openPlannerSlideout(page), 'Seeded planner draft must be available').toBe(true);

    // Upload mode toggle
    await expect(page.getByRole('button', { name: 'File', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Drive', exact: true })).toBeVisible();

    // Caption + hashtags
    await expect(page.getByPlaceholder('Write an engaging caption...')).toBeVisible();
    await expect(page.getByPlaceholder('#brand #marketing #ugc')).toBeVisible();

    // Schedule. "Schedule Time" as a section label is gone; the control is the
    // DateTimePicker trigger, asserted on what it IS.
    await expect(page.locator('button[aria-haspopup="dialog"]').first()).toBeVisible();

    const submitButton = page.getByRole('button', { name: /Schedule Post|Submit for Approval/ });
    await expect(submitButton.first()).toBeVisible();
  });

  test('description character counter shows correct count', async ({ page }) => {
    expect(await openPlannerSlideout(page), 'Seeded planner draft must be available').toBe(true);

    const textarea = page.getByPlaceholder('Write an engaging caption...');
    await textarea.fill('Hello World');

    // Character counter format: "11 / 2200"
    await expect(page.getByText('11 / 2200')).toBeVisible();
  });

  test('hashtag counter tracks hashtag count', async ({ page }) => {
    expect(await openPlannerSlideout(page), 'Seeded planner draft must be available').toBe(true);

    const hashtagInput = page.getByPlaceholder('#brand #marketing #ugc');
    await hashtagInput.fill('#test #e2e #playwright');

    // Hashtag counter: "3 / 5"
    await expect(page.getByText('3 / 5')).toBeVisible();
  });

  test('quick schedule presets are visible', async ({ page }) => {
    expect(await openPlannerSlideout(page), 'Seeded planner draft must be available').toBe(true);

    // The presets moved INSIDE the DateTimePicker popover
    // (components/ui/DateTimePicker.tsx) — they are no longer a row on the
    // page, so the picker has to be opened before they exist.
    // Scope to the slideout: planner rows BEHIND the modal have their own
    // date triggers, and `.first()` picked one of those — the click then
    // bounced off the modal backdrop until the test timed out.
    const slideout = page.getByRole('dialog', { name: 'Post Details' });
    await slideout.locator('button[aria-haspopup="dialog"]').first().click();

    await expect(page.getByRole('button', { name: 'In 1 hour' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'In 3 hours' })).toBeVisible();
  });

  test('/posts redirects to the Auto Poster', async ({ page }) => {
    await navigateTo(page, '/posts');

    // app/posts/page.tsx is a bare redirect. "Your Drops" and its "Create
    // Post" button went with the page.
    await expect(page).toHaveURL(/\/posts\/create/);
    await expect(
      page.getByRole('heading', { name: 'Auto Poster' }),
    ).toBeVisible({ timeout: 10_000 });
  });

  test('the planner lists posts and offers search', async ({ page }) => {
    await navigateTo(page, '/posts/create?tab=planner');
    await page.waitForLoadState('networkidle');

    // The ALL / SCHEDULED / PUBLISHED / FAILED status-filter row is gone. The
    // Planner table filters through a search box plus the Group & Sort menu
    // (components/posts/PlannerViewMenu.tsx).
    await expect(page.locator('[data-tutorial="post-planner"]')).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByPlaceholder('Search posts…')).toBeVisible();
    await expect(page.getByTestId('planner-view-control').first()).toBeVisible();
  });

  // MOVED TO THE NEW RULING (owner, 2026-11-14): the views left this menu for
  // the tab bar ("The calendar and the board view should show up in this
  // navbar ... Then remove it from the organizing orgnaize button").
  test('the planner Group & Sort menu offers Group and Sort only; the views are tabs', async ({ page }) => {
    await navigateTo(page, '/posts/create?tab=planner');
    await page.waitForLoadState('networkidle');

    await page.getByTestId('planner-view-control').first().click();
    await expect(page.getByRole('menuitemradio', { name: 'No grouping' })).toBeVisible();
    await expect(page.getByRole('menuitemradio', { name: 'Most recent' })).toBeVisible();
    await expect(page.getByRole('menuitemradio', { name: 'List' })).toHaveCount(0);
    await expect(page.getByRole('menuitemradio', { name: 'Calendar' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tab', { name: 'Board' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Calendar' })).toBeVisible();
  });

  test('upload mode toggles between File and Drive', async ({ page }) => {
    expect(await openPlannerSlideout(page), 'Seeded planner draft must be available').toBe(true);

    // Default is File mode — shows drag area with "Click or drag to upload"
    await expect(page.getByText('Click or drag to upload')).toBeVisible();

    // Switch to Drive mode
    await page.getByRole('button', { name: 'Drive', exact: true }).click();

    // Drive mode shows URL input
    await expect(
      page.getByPlaceholder('https://drive.google.com/file/d/...'),
    ).toBeVisible();

    // Switch back to File
    await page.getByRole('button', { name: 'File', exact: true }).click();
    await expect(page.getByText('Click or drag to upload')).toBeVisible();
  });
});
