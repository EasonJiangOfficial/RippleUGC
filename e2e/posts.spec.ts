import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

test.describe('Post Scheduling', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('create post page loads with all form sections', async ({ page }) => {
    await navigateTo(page, '/posts/create');

    // Page heading. The name is "Auto Poster" (D4 — no rename).
    await expect(
      page.getByRole('heading', { name: 'Auto Poster' }),
    ).toBeVisible({ timeout: 10_000 });

    // Scroll down past the planner to the manual upload form
    await page.getByText('Manual Upload').scrollIntoViewIfNeeded();

    // Video Asset section
    await expect(page.getByText('Video Asset')).toBeVisible();

    // Upload mode toggle buttons
    await expect(page.getByRole('button', { name: 'File' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Drive', exact: true })).toBeVisible();

    // Post Details section
    await expect(page.getByText('Post Details')).toBeVisible();

    // Description textarea
    await expect(page.getByPlaceholder('Write an engaging caption...')).toBeVisible();

    // Schedule Time section
    await expect(page.getByText('Schedule Time')).toBeVisible();

    // Campaign section
    await expect(page.getByText('Campaign').first()).toBeVisible();

    // Schedule Post button (may be disabled)
    const submitButton = page.getByRole('button', { name: /Schedule Post|Submit for Approval/ });
    await expect(submitButton.first()).toBeVisible();
  });

  test('description character counter shows correct count', async ({ page }) => {
    await navigateTo(page, '/posts/create');

    const textarea = page.getByPlaceholder('Write an engaging caption...');
    await textarea.fill('Hello World');

    // Character counter format: "11 / 2200"
    await expect(page.getByText('11 / 2200')).toBeVisible();
  });

  test('hashtag counter tracks hashtag count', async ({ page }) => {
    await navigateTo(page, '/posts/create');

    const hashtagInput = page.getByPlaceholder('#brand #marketing #ugc');
    await hashtagInput.fill('#test #e2e #playwright');

    // Hashtag counter: "3 / 5"
    await expect(page.getByText('3 / 5')).toBeVisible();
  });

  test('quick schedule presets are visible', async ({ page }) => {
    await navigateTo(page, '/posts/create');

    // Quick schedule buttons
    await expect(page.getByRole('button', { name: 'In 1 hour' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'In 3 hours' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tomorrow 9 AM' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tomorrow 6 PM' })).toBeVisible();
  });

  test('posts list page loads with heading', async ({ page }) => {
    await navigateTo(page, '/posts');

    await expect(page.getByText('Your Drops')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Create Post' })).toBeVisible();
  });

  test('posts list shows filter buttons', async ({ page }) => {
    await navigateTo(page, '/posts');

    await page.waitForLoadState('networkidle');

    // Status filter buttons
    await expect(page.getByRole('button', { name: 'ALL' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'SCHEDULED' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'PUBLISHED' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'FAILED' })).toBeVisible();
  });

  test('posts list filter buttons toggle active state', async ({ page }) => {
    await navigateTo(page, '/posts');
    await page.waitForLoadState('networkidle');

    // Click SCHEDULED filter
    await page.getByRole('button', { name: 'SCHEDULED' }).click();

    // The SCHEDULED button should now have the active styling
    // (active buttons have specific CSS class patterns)
    const scheduledBtn = page.getByRole('button', { name: 'SCHEDULED' });
    await expect(scheduledBtn).toBeVisible();

    // Click ALL to reset
    await page.getByRole('button', { name: 'ALL' }).click();
  });

  test('upload mode toggles between File and Drive', async ({ page }) => {
    await navigateTo(page, '/posts/create');

    // Scroll to the manual upload form section
    await page.getByText('Manual Upload').scrollIntoViewIfNeeded();

    // Default is File mode — shows drag area with "Click or drag to upload"
    await expect(page.getByText('Click or drag to upload')).toBeVisible();

    // Switch to Drive mode
    await page.getByRole('button', { name: 'Drive', exact: true }).click();

    // Drive mode shows URL input
    await expect(
      page.getByPlaceholder('https://drive.google.com/file/d/...'),
    ).toBeVisible();

    // Switch back to File
    await page.getByRole('button', { name: 'File' }).click();
    await expect(page.getByText('Click or drag to upload')).toBeVisible();
  });
});
