import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

/**
 * ⚠️ THERE IS NO `/calendar` PAGE. `app/calendar/` does not exist — a bare GET
 * 404s. Every test in this file used to `navigateTo(page, '/calendar')` and
 * then wait ten seconds for a heading on a Next.js not-found page.
 *
 * The calendar did not go away; it stopped being a route. It is a VIEW inside
 * the Auto Poster's Planner tab, chosen from the same Group & Sort menu the
 * list uses (D13 — see app/posts/create/page.tsx:393 and
 * components/posts/PlannerViewMenu.tsx). The component underneath
 * (components/posts/PostCalendar) is unchanged: month/week/day switcher,
 * Today button, Sun..Sat headers and chevron arrows are all still there, which
 * is why these assertions survive intact once they are pointed at the right
 * surface.
 *
 * `plannerView` is component state, not a URL parameter, so there is no deep
 * link — the view has to be selected through the menu.
 */
async function openCalendarView(page: import('@playwright/test').Page) {
  await navigateTo(page, '/posts/create?tab=planner');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('planner-view-control').first().click();
  await page.getByRole('menuitemradio', { name: 'Calendar' }).click();
  // The month/week/day switcher only exists once PostCalendar is mounted.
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
    await openCalendarView(page);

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
    await openCalendarView(page);

    // Switch to week view
    await page.getByRole('button', { name: 'week', exact: true }).click();

    // Week view shows a time column and day columns with hour-based grid
    // It shows "Time" header text in the grid.
    //
    // ⚠️ `exact: true`. The substring form matched a SECOND element — the
    // TikTok-business reconnect banner's message, whose copy contains the word
    // "time" — and died on strict mode, not on a missing calendar. The week
    // grid's column header (components/posts/PostCalendar.tsx:820) is exactly
    // "Time", the banner's sentence is not, so pinning exactness names the one
    // element the assertion was always about.
    await expect(page.getByText('Time', { exact: true })).toBeVisible({ timeout: 5_000 });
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
    // reader could read either. The arrows now carry `aria-label` (the label
    // names the unit the view steps by, so it is "Next month" here).
    await page.getByRole('button', { name: 'Next month', exact: true }).click();

    // Header should change to the next month
    await expect(header).not.toHaveText(initialText ?? '', { timeout: 3_000 });
  });
});
