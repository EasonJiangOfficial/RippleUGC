import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

test.describe('Mobile Responsiveness', () => {
  test.use({ viewport: { width: 375, height: 812 } }); // iPhone X dimensions

  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('dashboard renders without horizontal scroll at 375px width', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    // Check that the page body doesn't overflow horizontally
    const scrollWidth = await page.evaluate(() => document.body.scrollWidth);
    const clientWidth = await page.evaluate(() => document.body.clientWidth);

    // Allow a small tolerance (2px) for sub-pixel rendering
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 2);
  });

  test('dashboard greeting is visible on mobile', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    await expect(
      page.getByText(/Good (morning|afternoon|evening)/),
    ).toBeVisible({ timeout: 10_000 });
  });

  test('create post form is usable on mobile', async ({ page }) => {
    await navigateTo(page, '/posts/create');

    // Page heading visible. The name is "Auto Poster" (D4 — no rename).
    await expect(
      page.getByRole('heading', { name: 'Auto Poster' }),
    ).toBeVisible({ timeout: 10_000 });

    // Scroll to the manual upload form
    await page.getByText('Manual Upload').scrollIntoViewIfNeeded();

    // Description textarea is visible and interactable
    const textarea = page.getByPlaceholder('Write an engaging caption...');
    await expect(textarea).toBeVisible();
    await textarea.fill('Mobile test caption');
    await expect(page.getByText('19 / 2200')).toBeVisible();

    // Mobile sticky submit button should be visible (the lg:hidden one)
    const submitButton = page.getByRole('button', { name: /Schedule Post|Submit for Approval/ });
    await expect(submitButton.first()).toBeVisible();

    // No horizontal overflow
    const scrollWidth = await page.evaluate(() => document.body.scrollWidth);
    const clientWidth = await page.evaluate(() => document.body.clientWidth);
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 2);
  });

  test('posts list renders properly on mobile', async ({ page }) => {
    await navigateTo(page, '/posts');

    await expect(page.getByText('Your Drops')).toBeVisible({ timeout: 10_000 });

    // No horizontal overflow
    const scrollWidth = await page.evaluate(() => document.body.scrollWidth);
    const clientWidth = await page.evaluate(() => document.body.clientWidth);
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 2);
  });

  test('calendar renders on mobile', async ({ page }) => {
    await navigateTo(page, '/calendar');

    await expect(page.getByRole('heading', { name: 'Calendar' })).toBeVisible({ timeout: 10_000 });
  });
});
