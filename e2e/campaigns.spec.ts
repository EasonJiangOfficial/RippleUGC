import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

/**
 * Open the create wizard. "New UGC Deal" opens a modal that defaults to the
 * JOIN tab (CampaignsPageContent.tsx:437) — the old spec typed straight into
 * a `placeholder="Campaign name"` input that has not existed since campaigns
 * became a two-tab wizard, so every fill timed out on a field that was never
 * going to render.
 */
async function openCreateWizard(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: /New UGC Deal/ }).click();
  await expect(page.getByRole('dialog', { name: 'New UGC Deal' })).toBeVisible({
    timeout: 5_000,
  });
  await page.getByRole('button', { name: 'Create your own' }).click();
  // "Create your own" lands on an intro pane, not the form — the wizard's
  // first step is behind "Start setup".
  await page.getByRole('button', { name: 'Start setup' }).click();
  const nameInput = page.locator('#create-campaign-name');
  await expect(nameInput).toBeVisible({ timeout: 10_000 });
  return nameInput;
}

test.describe('Campaigns', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('campaigns page loads with header and New Campaign button', async ({ page }) => {
    await navigateTo(page, '/campaigns');

    // Use .first() to avoid strict mode failure — the sidebar also contains "Campaigns"
    await expect(page.getByRole('heading', { name: 'UGC Deals' }).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: /New UGC Deal/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Join Brand/ })).toBeVisible();
  });

  test('create campaign with valid name — appears in list', async ({ page }) => {
    await navigateTo(page, '/campaigns');

    const campaignName = `Test Campaign ${Date.now()}`;

    const nameInput = await openCreateWizard(page);
    await nameInput.fill(campaignName);

    // Submit. The button says "Create UGC deal", not "Create". Creating no
    // longer closes the modal either — StepBasics POSTs /api/campaigns and
    // hands the new deal to the wizard's REVIEW step, so the list behind is
    // not what proves the write landed.
    const [created] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes('/api/campaigns') && r.request().method() === 'POST',
      ),
      page.getByRole('button', { name: 'Create UGC deal' }).click(),
    ]);
    expect(created.ok()).toBeTruthy();
    const id = ((await created.json()) as { id?: string }).id;
    expect(id).toBeTruthy();

    try {
      await navigateTo(page, '/campaigns');
      await expect(page.getByText(campaignName).first()).toBeVisible({ timeout: 15_000 });
    } finally {
      // ⚠️ CLEAN UP, or this test breaks the NEXT run rather than itself. The
      // FREE/PRO plan caps UGC deals (the page reads "1/3 UGC deals used") and
      // disables "New UGC Deal" at the ceiling — so a test that leaks one deal
      // per run poisons the account after two runs, and the failure surfaces
      // in a DIFFERENT test ("New UGC Deal" is disabled) with no clue why.
      await page.request.delete(`/api/campaigns/${id}`);
    }
  });

  test('create campaign with empty name — form requires input', async ({ page }) => {
    await navigateTo(page, '/campaigns');

    const nameInput = await openCreateWizard(page);
    await expect(nameInput).toBeVisible();

    // The empty-name guard is no longer the browser's `required` attribute.
    // The wizard's primary button is simply DISABLED until a name is typed,
    // which is a better guard than a form the user can submit and be scolded
    // for — so assert that, and that typing releases it.
    const create = page.getByRole('button', { name: 'Create UGC deal' });
    await expect(create).toBeDisabled();

    await nameInput.fill('Not empty');
    await expect(create).toBeEnabled();
  });

  test('campaign list shows existing campaigns', async ({ page }) => {
    await navigateTo(page, '/campaigns');

    // Wait for loading to finish
    await page.waitForLoadState('networkidle');

    // "Your Campaigns" is gone with the rename. The list section heading is
    // "Your UGC deals" when ungrouped and the group name (e.g. "UGC deals")
    // when grouped, so match the phrase both spellings share.
    await expect(
      page.getByRole('heading', { name: /UGC deals/i }).first(),
    ).toBeVisible({ timeout: 10_000 });
  });
});
