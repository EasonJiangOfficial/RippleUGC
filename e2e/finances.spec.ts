import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';
import {
  connectAccountForTestUser,
  disconnectAccountForTestUser,
} from './helpers/connected-account';

test.describe('Finances', () => {
  // `/finances` is gated on the "accounts" onboarding step
  // (NAV_RULES["/finances"] = "accounts"), and app/finances/layout.tsx
  // redirects away server-side when it is incomplete — so without this the
  // three tests below assert about a page they never reach. Scoped here, and
  // removed again, rather than seeded globally: see the fixture's header for
  // why completing that step for every spec is not a safe shortcut.
  test.beforeAll(connectAccountForTestUser);
  test.afterAll(disconnectAccountForTestUser);

  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('finances page loads with heading and summary cards', async ({ page }) => {
    await navigateTo(page, '/finances');

    // Page heading
    await expect(page.getByRole('heading', { name: 'Finances' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Track your earnings across UGC deals.')).toBeVisible();

    // Summary stat cards
    // No "This Month" card (2026-10-20, one home per figure: the earnings
    // calendar owns a month's earnings).
    await expect(page.getByText('Total Earned')).toBeVisible();
    await expect(page.getByText('Avg per Video')).toBeVisible();
    await expect(page.getByText('Total Videos')).toBeVisible();
  });

  test('export CSV downloads the displayed earnings with exact values', async ({ page }) => {
    // This is a browser CSV contract with an explicit synthetic response row;
    // it does not claim to test earnings calculation or create payable money.
    await page.route('**/api/finances?*', async route => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      const body = await response.json();
      body.earnings = [{
        id: 'e2e-csv-row', description: 'CSV fixture, quoted', postedAt: '2026-09-07T12:00:00Z',
        campaignId: null, campaignName: 'CSV fixture deal', videoFilename: 'fixture.mp4',
        totalViews: 123, basePay: 12.5, bonus: 0, cpm: 0, totalEarned: 12.5,
        computedAmount: 12.5, excluded: false, tier: null, isManualOverride: false,
        overrideSource: null, paymentOverride: null, scheduledPostId: null, targets: [],
      }];
      body.campaignEarnings = [];
      await route.fulfill({ response, json: body });
    });
    await navigateTo(page, '/finances');
    const exportBtn = page.getByRole('button', { name: /Export CSV/ });
    await expect(exportBtn).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), exportBtn.click()]);
    expect(download.suggestedFilename()).toMatch(/^earnings-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(await download.failure()).toBeNull();
    const stream = await download.createReadStream();
    expect(stream).not.toBeNull();
    const chunks: Buffer[] = [];
    for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
    const csv = Buffer.concat(chunks).toString('utf8');
    expect(csv.split('\n')).toHaveLength(2);
    expect(csv).toContain('Date,UGC Deal,Description,Views,Base Pay,CPM,Bonus,Total Earned,Tier');
    expect(csv).toContain('"CSV fixture deal","CSV fixture, quoted",123,12.50,0.00,0.00,12.50,');
  });

  test('campaign filter dropdown works', async ({ page }) => {
    await navigateTo(page, '/finances');
    await page.waitForLoadState('networkidle');

    // The campaign filter button shows "All Campaigns" by default
    const filterBtn = page.getByRole('button', { name: /All UGC Deals/ });
    await expect(filterBtn).toBeVisible({ timeout: 10_000 });

    // Click to open dropdown
    await filterBtn.click();

    // Dropdown should show "All Campaigns" as an option
    await expect(
      page.locator('button').filter({ hasText: 'All UGC Deals' }).last(),
    ).toBeVisible();
  });
});
