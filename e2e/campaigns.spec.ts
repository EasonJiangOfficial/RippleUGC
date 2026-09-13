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
  // ⚠️ A TAB, NOT A BUTTON. The hand-rolled button strip in this modal was
  // moved onto the shared `ui/Tabs` primitive (CampaignsPageContent.tsx:50 and
  // :~800) so a screen reader gets role="tablist"/role="tab"/aria-selected
  // instead of two unrelated buttons. `getByRole('button', …)` therefore
  // matches nothing and timed out on a control that is right there on screen.
  await page.getByRole('tab', { name: 'Create your own' }).click();
  // "Create your own" lands on an intro pane, not the form. "Start setup" now
  // NAVIGATES to the standalone guided wizard at /campaigns/new (owner feature
  // #70) rather than swapping the modal's body.
  await page.getByRole('button', { name: 'Start setup' }).click();
  await page.waitForURL('**/campaigns/new', { timeout: 15_000 });

  // Step 1 is the normal-vs-boosted fulfilment choice, and its Continue is
  // disabled until one is picked, so the name field is one screen further in
  // than it used to be.
  await page.getByRole('radio', { name: 'Normal: non-phone posting' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();

  const nameInput = page.locator('#create-campaign-name');
  await expect(nameInput).toBeVisible({ timeout: 10_000 });
  return nameInput;
}

/** Click the current step's Continue and wait for the next step's kicker. */
async function continueToStep(
  page: import('@playwright/test').Page,
  step: number,
) {
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText(`Step ${step}`, { exact: true })).toBeVisible({
    timeout: 15_000,
  });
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

    // ⛳ THE CREATE MOMENT MOVED. StepBasics used to POST /api/campaigns the
    // instant a name was typed, which is how an abandoned wizard left a real,
    // listed, allowance-consuming deal behind that had only a name. Owner,
    // 2026-08-26: *"if a ugc deal is in the middle of creation but doesnt
    // finish it shouldnt show up it should be discarded"*. Steps 2-5 now
    // buffer client-side and the row is POSTed exactly ONCE, when the creator
    // leaves the pay step for the connect step (app/campaigns/new/page.tsx).
    // So "creating a campaign" is now four Continues, not one button called
    // "Create UGC deal" — that label no longer exists in this flow.
    await continueToStep(page, 3); // → hashtags
    await continueToStep(page, 4); // → daily limit
    await continueToStep(page, 5); // → pay

    // Pay accepts every lane blank, so Continue here is valid as-is and is the
    // step that crosses the persistence boundary.
    const [created] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes('/api/campaigns') && r.request().method() === 'POST',
      ),
      page.getByRole('button', { name: 'Continue' }).click(),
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
    // The wizard step's primary button is simply DISABLED until a name is
    // typed (StepBasics `primaryDisabled={name.trim().length === 0}`), which is
    // a better guard than a form the user can submit and be scolded for — so
    // assert that, and that typing releases it. The label is "Continue": this
    // step no longer creates anything, it only advances.
    const create = page.getByRole('button', { name: 'Continue' });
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
