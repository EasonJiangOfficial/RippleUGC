import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

test.describe('Calendar', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('calendar page loads with heading and view toggle', async ({ page }) => {
    await navigateTo(page, '/calendar');

    await expect(page.getByRole('heading', { name: 'Calendar' })).toBeVisible({ timeout: 10_000 });

    // View mode switcher buttons: month, week, day
    await expect(page.getByRole('button', { name: /month/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /week/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /^day$/i })).toBeVisible();
  });

  test('month view shows weekday headers', async ({ page }) => {
    await navigateTo(page, '/calendar');
    await page.waitForLoadState('networkidle');

    // Default view is month — should show weekday headers
    await expect(page.getByText('Sun', { exact: true })).toBeVisible();
    await expect(page.getByText('Mon', { exact: true })).toBeVisible();
    await expect(page.getByText('Tue', { exact: true })).toBeVisible();
    await expect(page.getByText('Wed', { exact: true })).toBeVisible();
    await expect(page.getByText('Thu', { exact: true })).toBeVisible();
    await expect(page.getByText('Fri', { exact: true })).toBeVisible();
    await expect(page.getByText('Sat', { exact: true })).toBeVisible();
  });

  test('Today button navigates to current month', async ({ page }) => {
    await navigateTo(page, '/calendar');
    await page.waitForLoadState('networkidle');

    // The Today button should be visible in the navigation bar
    const todayBtn = page.getByRole('button', { name: 'Today' });
    await expect(todayBtn).toBeVisible();
    await todayBtn.click();

    // The calendar should show the current month/year in the header
    const now = new Date();
    const monthName = now.toLocaleString('en-US', { month: 'long' });
    await expect(page.getByText(new RegExp(monthName))).toBeVisible();
  });

  test('week view toggle works', async ({ page }) => {
    await navigateTo(page, '/calendar');
    await page.waitForLoadState('networkidle');

    // Switch to week view
    await page.getByRole('button', { name: /week/i }).click();

    // Week view shows a time column and day columns with hour-based grid
    // It shows "Time" header text in the grid
    await expect(page.getByText('Time')).toBeVisible({ timeout: 5_000 });
  });

  test('day view toggle works', async ({ page }) => {
    await navigateTo(page, '/calendar');
    await page.waitForLoadState('networkidle');

    // Switch to day view
    await page.getByRole('button', { name: /^day$/i }).click();

    // Day view header shows the full date like "Wednesday, March 26, 2026"
    // and a "New Post" button
    await expect(page.getByRole('button', { name: /New Post/ })).toBeVisible({
      timeout: 5_000,
    });
  });

  test('navigation arrows move between periods', async ({ page }) => {
    await navigateTo(page, '/calendar');
    await page.waitForLoadState('networkidle');

    // Get the current header text (month/year)
    const header = page.locator('h2').first();
    const initialText = await header.textContent();

    // Click the forward arrow (ChevronRight button)
    const nextBtn = page.locator('button').filter({ has: page.locator('svg.lucide-chevron-right') });
    await nextBtn.click();

    // Header should change to the next month
    await expect(header).not.toHaveText(initialText ?? '', { timeout: 3_000 });
  });
});
