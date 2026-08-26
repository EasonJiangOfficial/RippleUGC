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
      page.getByText("Here's your content performance overview."),
    ).toBeVisible();
  });

  test('dashboard shows metric stat cards', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    // Labels come from the stat-card array at app/dashboard/page.tsx:861.
    // "Total Posted" / "Total Views" / "This Week" are gone — the first two
    // dropped the "Total" prefix, and "This Week" was replaced by
    // "Via Ripple (7d)", which counts only posts Ripple published.
    await expect(page.getByText('Posted', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Scheduled', { exact: true })).toBeVisible();
    await expect(page.getByText('Via Ripple (7d)')).toBeVisible();
    await expect(page.getByText('Videos', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Earnings', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Failed', { exact: true })).toBeVisible();
  });

  test('Views by Campaign section renders with range toggle buttons', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    // Section heading is visible
    await expect(page.getByText('Views by UGC Deal')).toBeVisible({ timeout: 10_000 });

    // The per-card 7d/30d/90d toggle is GONE (owner 2026-07-21, see
    // app/dashboard/page.tsx:612). ONE page-level range row now drives every
    // windowed card: 1d · 1w · 2w · 1m · All time · Custom.
    await expect(page.getByRole('button', { name: '1d', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '1w', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'All time' })).toBeVisible();
  });

  test('Views by Campaign range toggle changes active button', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    await expect(page.getByText('Views by UGC Deal')).toBeVisible({ timeout: 10_000 });

    // Selection is announced with `aria-pressed`, not a Tailwind colour class.
    // The old assertion keyed on `bg-blue-600`, which is a design token the v2
    // palette no longer uses — and a class name is presentation, exactly the
    // kind of thing that rots. `aria-pressed` is the state itself.
    const btn1w = page.getByRole('button', { name: '1w', exact: true });
    await btn1w.click();
    await expect(btn1w).toHaveAttribute('aria-pressed', 'true', { timeout: 5_000 });

    const btnAll = page.getByRole('button', { name: 'All time' });
    await btnAll.click();
    await expect(btnAll).toHaveAttribute('aria-pressed', 'true', { timeout: 5_000 });
  });

  test('Recent Activity section is visible', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    // The "Recent Activity" HEADING is gone; the section it named is now
    // "Top videos" + "Latest Posts" (owner correction 2026-07-20,
    // app/dashboard/page.tsx:1087). The container keeps its
    // data-tutorial="recent-activity" hook, which the driver.js tour targets —
    // that is app-owned wiring, not copy, so it is the stable thing to assert.
    await expect(page.locator('[data-tutorial="recent-activity"]')).toBeVisible({
      timeout: 10_000,
    });
  });

  test('Recent Activity section shows PostCards or empty state', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    await expect(page.locator('[data-tutorial="recent-activity"]')).toBeVisible({
      timeout: 10_000,
    });

    // Latest Posts is the card that used to be the Recent Activity PostCards.
    // PR #1501 replaced the centred poster (and the old "your creators'
    // content syncs" sentence) with ChartEmpty. Pin the locator on the
    // attribute, not the sentence: copy has already moved once, and
    // ChartEmpty also appears on Top Videos / analytics bands, so this
    // MUST stay scoped to the Latest Posts card.
    const latestPosts = page.locator(
      '[data-tutorial="recent-activity"] [data-dashboard-card="latestPosts"]',
    );
    await expect(latestPosts).toBeVisible();

    const emptyState = latestPosts.locator('[data-chart-empty="true"]');
    // Filled body is a <ul> of LatestPostRow <li>s. The old PostCard
    // stack (space-y-3 children) is gone, so a class-name locator here
    // would be as dead as the sentence above.
    const postItems = latestPosts.locator('ul > li');

    // Self-fetch: loading shows a spinner, not either of these. Wait until
    // the card settles before branching, or `hasEmpty` is always false.
    await expect(emptyState.or(postItems.first())).toBeVisible({
      timeout: 10_000,
    });

    if (await emptyState.isVisible()) {
      await expect(emptyState).toBeVisible();
    } else {
      await expect(postItems.first()).toBeVisible();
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

  test('the creator nav offers the dashboard\'s onward links', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    // The dashboard's own "quick action" tiles (Create Post / Campaigns /
    // Accounts) were removed — no source file renders them any more. The
    // navigation they provided lives in the sidebar, so that is what this
    // guards now. Note the labels: "Campaigns" is "UGC Deals" throughout, and
    // the /dashboard item itself reads "Analytics" (PR #1460).
    const nav = page.getByRole('navigation').first();
    await expect(nav.getByRole('link', { name: 'Auto Poster' })).toBeVisible({
      timeout: 10_000,
    });
    await expect(nav.getByRole('link', { name: 'Analytics' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Finances' })).toBeVisible();
  });
});
