import { seedPlannerFixture, cleanupPlannerFixture } from './helpers/planner-fixture';
import { test, expect } from '@playwright/test';
import {
  login,
  openPlannerSlideout,
  TEST_USER_EMAIL,
  TEST_USER_PASSWORD,
  navigateTo,
} from './helpers';

test.beforeAll(seedPlannerFixture);
test.afterAll(cleanupPlannerFixture);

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

    // The standalone "Manual Upload" block is gone — the post form is the
    // planner slideout now. See e2e/helpers.ts#openPlannerSlideout.
    expect(await openPlannerSlideout(page), 'Seeded planner draft must be available').toBe(true);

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

  test('the planner renders properly on mobile', async ({ page }) => {
    // /posts is a bare redirect to /posts/create; "Your Drops" went with the
    // page it named. The list is the Planner tab.
    await navigateTo(page, '/posts/create?tab=planner');

    await expect(page.locator('[data-tutorial="post-planner"]')).toBeVisible({
      timeout: 10_000,
    });

    // No horizontal overflow
    const scrollWidth = await page.evaluate(() => document.body.scrollWidth);
    const clientWidth = await page.evaluate(() => document.body.clientWidth);
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 2);
  });

  test('the calendar view renders on mobile', async ({ page }) => {
    // `app/calendar/` no longer exists — a bare GET 404s. The calendar is a
    // view inside the Planner tab; see the header note in e2e/calendar.spec.ts.
    await navigateTo(page, '/posts/create?tab=planner');
    await page.waitForLoadState('networkidle');
    await page.getByTestId('planner-view-control').first().click();
    await page.getByRole('menuitemradio', { name: 'Calendar' }).click();

    // `{ exact: true }`, not /month/i: the calendar also renders "Previous
    // month" and "Next month" arrow buttons, so the loose regex resolved to
    // three elements and failed strict mode. This is the forward-merge from
    // origin/main surfacing — the arrows gained aria-labels there.
    await expect(
      page.getByRole('button', { name: 'month', exact: true }),
    ).toBeVisible({ timeout: 10_000 });

    // The month grid is wider than a 390px viewport, so it scrolls INSIDE its
    // own box — the page body must not (app/posts/create/page.tsx:404).
    const scrollWidth = await page.evaluate(() => document.body.scrollWidth);
    const clientWidth = await page.evaluate(() => document.body.clientWidth);
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 2);
  });
});
