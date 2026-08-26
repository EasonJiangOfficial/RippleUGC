import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';
import {
  createFixtureCampaign,
  deleteFixtureCampaigns,
} from './helpers/campaign-fixture';

// ─── Tests ──────────────────────────────────────────────────────────────────

// ⚠️ THREE THINGS HERE HAD ROTTED, AND EACH HID THE NEXT.
//
// 1. The card is titled "Posting Target". It was "Daily Video Target" when
//    these specs were written (`app/campaigns/[id]/page.tsx` — formerly
//    "Budget & Target", #958), so the very first assertion never matched and
//    nothing below it ever ran.
// 2. Behind that, the range is 1–30, not 1–10. `input[type="number"][min="1"]
//    [max="10"]` therefore resolved to nothing even once the card was found.
// 3. And the Edit button was reached by counting every "Edit" on the page and
//    taking `nth(1)`. The page has three; which one is second is an accident
//    of layout.
//
// All three are the copy-keyed-selector failure documented above `login()`.
// The card exposes `data-testid="budget-target-card"` and the input
// `id="daily-target-input"` — those are what it IS, so this file uses them
// and stops guessing.
test.describe('Campaign Settings — Posting Target', () => {
  let campaignId: string;

  // The campaign is seeded, not clicked into existence. The old helper drove
  // the "New UGC Deal" modal's name field, which no longer exists — creating
  // your own now routes to the /campaigns/new wizard — and it minted one deal
  // per test against a plan cap of 3 with no cleanup. See the fixture header.
  test.beforeAll(async () => {
    campaignId = await createFixtureCampaign();
  });
  test.afterAll(deleteFixtureCampaigns);

  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });

    await navigateTo(page, `/campaigns/${campaignId}`);
  });

  /** The Posting Target card, and the controls inside it. */
  const card = (page: import('@playwright/test').Page) =>
    page.getByTestId('budget-target-card');
  const targetInput = (page: import('@playwright/test').Page) =>
    page.locator('#daily-target-input');

  test('Posting Target section is visible', async ({ page }) => {
    await expect(card(page)).toBeVisible({ timeout: 10_000 });

    // The current value text ("1 video per day") should also be present
    await expect(card(page).getByText(/video.* per day/)).toBeVisible();
  });

  test('clicking Edit shows the number input', async ({ page }) => {
    await expect(card(page)).toBeVisible({ timeout: 10_000 });

    await card(page).getByRole('button', { name: 'Edit' }).click();

    await expect(targetInput(page)).toBeVisible({ timeout: 5_000 });
  });

  test('can change the posting target with the number input', async ({ page }) => {
    await expect(card(page)).toBeVisible({ timeout: 10_000 });
    await card(page).getByRole('button', { name: 'Edit' }).click();

    const numInput = targetInput(page);
    await expect(numInput).toBeVisible({ timeout: 5_000 });

    await numInput.fill('3');
    await expect(numInput).toHaveValue('3');
  });

  test('saving the posting target persists the updated value', async ({ page }) => {
    await expect(card(page)).toBeVisible({ timeout: 10_000 });
    await card(page).getByRole('button', { name: 'Edit' }).click();

    const numInput = targetInput(page);
    await expect(numInput).toBeVisible({ timeout: 5_000 });
    await numInput.fill('5');

    await card(page).getByRole('button', { name: 'Save' }).click();

    // After save, the edit form closes and the display value updates.
    await expect(numInput).not.toBeVisible({ timeout: 5_000 });
    await expect(card(page).getByText('5 videos per day')).toBeVisible({
      timeout: 10_000,
    });
  });

  test('cancel discards changes to the posting target', async ({ page }) => {
    await expect(card(page)).toBeVisible({ timeout: 10_000 });

    const displayed = card(page).getByText(/video.* per day/).first();
    const initialText = (await displayed.textContent())?.trim();

    await card(page).getByRole('button', { name: 'Edit' }).click();
    const numInput = targetInput(page);
    await expect(numInput).toBeVisible({ timeout: 5_000 });
    await numInput.fill('9');

    await card(page).getByRole('button', { name: 'Cancel' }).click();

    await expect(numInput).not.toBeVisible({ timeout: 5_000 });
    if (initialText) {
      await expect(card(page).getByText(initialText)).toBeVisible({
        timeout: 5_000,
      });
    }
  });

  test('posting target input enforces the 1–30 range', async ({ page }) => {
    await expect(card(page)).toBeVisible({ timeout: 10_000 });
    await card(page).getByRole('button', { name: 'Edit' }).click();

    const numInput = targetInput(page);
    await expect(numInput).toBeVisible({ timeout: 5_000 });

    // 1–30, not 1–10: the cap was widened in the app and this assertion was
    // never updated, which is what made the input locator match nothing.
    await expect(numInput).toHaveAttribute('min', '1');
    await expect(numInput).toHaveAttribute('max', '30');
  });
});
