import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

/**
 * ⚠️ THERE IS NO `/calendar` PAGE. `app/calendar/` does not exist — a bare GET
 * 404s. Every test in this file used to `navigateTo(page, '/calendar')` and
 * then wait ten seconds for a heading on a Next.js not-found page.
 *
 * The calendar did not go away; it stopped being a route. It is the
 * Auto Poster's "Calendar" TAB (owner, 2026-11-14: "The calendar and the board
 * view should show up in this navbar. It shouldn't be hidden"), at
 * `?tab=planner&view=calendar`. It used to be picked from the Group & Sort
 * menu (D13); that menu has no View section any more.
 *
 * REBUILT 2026-11-14 (Metricool-style, owner: "calendar view should look like
 * metricool's"). What these tests now pin, and why they moved:
 *   - The default range is WEEK, not month. The arrows are named for the
 *     range they step ("Next week" by default).
 *   - Week is day COLUMNS, each headed by a role=button "Open <day>". There
 *     is no hour grid and no "Time" column header any more.
 *   - Month still has the Sun..Sat header row, once you pick Month.
 *   - Day still has a "New Post" button.
 * These tests reach it by clicking the tab, which is the path a creator takes.
 */
async function openCalendarView(page: import('@playwright/test').Page) {
  await navigateTo(page, '/posts/create?tab=planner');
  await page.waitForLoadState('networkidle');
  await page.getByRole('tab', { name: 'Calendar' }).click();
  // The day/week/month switcher only exists once PostCalendar is mounted.
  await expect(page.getByRole('button', { name: 'month', exact: true })).toBeVisible({
    timeout: 10_000,
  });
}

test.describe('Calendar', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('calendar view loads with its month/week/day toggle', async ({ page }) => {
    await openCalendarView(page);

    // No heading assertion: PostCalendar has never rendered one. The old
    // `getByRole('heading', { name: 'Calendar' })` matched the deleted page's
    // <h1>, so there is nothing to re-point it at.
    await expect(page.getByRole('button', { name: 'month', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'week', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'day', exact: true })).toBeVisible();
  });

  test('month view shows weekday headers', async ({ page }) => {
    await openCalendarView(page);

    // The default range is WEEK now; pick Month, which keeps the Sun..Sat
    // header row.
    await page.getByRole('button', { name: 'month', exact: true }).click();
    await expect(page.getByText('Sun', { exact: true })).toBeVisible();
    await expect(page.getByText('Mon', { exact: true })).toBeVisible();
    await expect(page.getByText('Tue', { exact: true })).toBeVisible();
    await expect(page.getByText('Wed', { exact: true })).toBeVisible();
    await expect(page.getByText('Thu', { exact: true })).toBeVisible();
    await expect(page.getByText('Fri', { exact: true })).toBeVisible();
    await expect(page.getByText('Sat', { exact: true })).toBeVisible();
  });

  test('Today button navigates to current month', async ({ page }) => {
    await openCalendarView(page);

    // Month view titles the range "<Month> <yyyy>"; step away, then Today
    // must bring that title back to the current month.
    await page.getByRole('button', { name: 'month', exact: true }).click();
    await page.getByRole('button', { name: 'Next month', exact: true }).click();

    const todayBtn = page.getByRole('button', { name: 'Today' });
    await expect(todayBtn).toBeVisible();
    await todayBtn.click();

    const now = new Date();
    const title = now.toLocaleString('en-US', { month: 'long', year: 'numeric' });
    await expect(page.getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible();
  });

  test('week view toggle works', async ({ page }) => {
    await openCalendarView(page);

    // Week is the default; leave it and come back so the toggle itself is
    // exercised.
    await page.getByRole('button', { name: 'month', exact: true }).click();
    await page.getByRole('button', { name: 'week', exact: true }).click();
    await expect(page.getByRole('button', { name: 'week', exact: true })).toHaveAttribute('aria-pressed', 'true');

    // The rebuilt week view is seven day COLUMNS (there is no hour grid and
    // no "Time" header any more). Each column is headed by a button that
    // opens that day: "Open <Weekday>, <Month> <d>".
    await expect(
      page.getByRole('button', {
        name: /^Open (Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), /,
      }),
    ).toHaveCount(7, { timeout: 5_000 });
  });

  test('day view toggle works', async ({ page }) => {
    await openCalendarView(page);

    // Switch to day view
    await page.getByRole('button', { name: 'day', exact: true }).click();

    // Day view header shows the full date like "Wednesday, March 26, 2026"
    // and a "New Post" button
    await expect(page.getByRole('button', { name: /New Post/ })).toBeVisible({
      timeout: 5_000,
    });
  });

  test('navigation arrows move between periods', async ({ page }) => {
    await openCalendarView(page);

    // Get the current header text (month/year)
    const header = page.locator('h2').first();
    const initialText = await header.textContent();

    // Click the forward arrow BY ITS ACCESSIBLE NAME. This used to be
    // `page.locator('button').filter({ has: page.locator('svg.lucide-chevron-right') })`
    // — a selector that only worked because the control had no name a screen
    // reader could read either. The arrows carry `aria-label` naming the unit
    // the view steps by: the default range is WEEK now, so "Next week".
    await page.getByRole('button', { name: 'Next week', exact: true }).click();

    // Header should change to the next week
    await expect(header).not.toHaveText(initialText ?? '', { timeout: 3_000 });
  });
});
