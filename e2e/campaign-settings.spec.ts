import { test, expect, type Page } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

// ─── Helper: create a campaign via the UI and return its URL ────────────────

async function createCampaignAndNavigate(page: Page): Promise<string> {
  await navigateTo(page, '/campaigns');

  const campaignName = `E2E Settings ${Date.now()}`;

  // Open the create modal
  await page.getByRole('button', { name: /New Campaign/ }).click();
  await expect(page.getByText('New Campaign').last()).toBeVisible({ timeout: 5_000 });

  await page.getByPlaceholder('Campaign name').fill(campaignName);

  // Wait for the API response after clicking Create
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().includes('/api/campaigns') && r.request().method() === 'POST',
      { timeout: 15_000 },
    ),
    page.getByRole('button', { name: 'Create' }).click(),
  ]);

  // Wait for the campaign card to appear in the list
  await expect(page.getByText(campaignName)).toBeVisible({ timeout: 15_000 });

  // Click the campaign card to navigate to its detail page
  await page.getByText(campaignName).click();

  // Wait for the campaign detail page to load
  await page.waitForURL('**/campaigns/**', { timeout: 15_000 });
  await page.waitForLoadState('networkidle');

  return page.url();
}

// ─── Tests ──────────────────────────────────────────────────────────────────

test.describe('Campaign Settings — Daily Video Target', () => {
  let campaignUrl: string;

  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });

    // Create a fresh campaign and navigate to it
    campaignUrl = await createCampaignAndNavigate(page);
  });

  test('Daily Video Target section is visible', async ({ page }) => {
    await expect(page.getByText('Daily Video Target')).toBeVisible({
      timeout: 10_000,
    });

    // The current value text ("1 video per day") should also be present
    await expect(page.getByText(/video.* per day/)).toBeVisible();
  });

  test('clicking Edit shows the number input', async ({ page }) => {
    await expect(page.getByText('Daily Video Target')).toBeVisible({
      timeout: 10_000,
    });

    // Click the pencil / Edit button next to Daily Video Target
    // The button has text "Edit" and is inside the Daily Video Target card
    const dailyTargetCard = page
      .locator('text=Daily Video Target')
      .locator('../..')
      .locator('..');

    const editButton = page
      .locator('text=Daily Video Target')
      .locator('../../../../..')
      .getByRole('button', { name: 'Edit' })
      .first();

    // Try a broader selector — the Edit button for Daily Video Target is
    // the second Edit button on the page (first is for Default Hashtags)
    const allEditButtons = page.getByRole('button', { name: 'Edit' });
    const count = await allEditButtons.count();

    // Prefer the second "Edit" button (Daily Video Target), fall back to first
    const targetEditBtn = count >= 2 ? allEditButtons.nth(1) : allEditButtons.first();
    await targetEditBtn.click();

    // The number input (min=1, max=10) should now be visible
    const numInput = page.locator('input[type="number"][min="1"][max="10"]');
    await expect(numInput).toBeVisible({ timeout: 5_000 });
  });

  test('can change daily video target value with the number input', async ({ page }) => {
    await expect(page.getByText('Daily Video Target')).toBeVisible({
      timeout: 10_000,
    });

    const allEditButtons = page.getByRole('button', { name: 'Edit' });
    const count = await allEditButtons.count();
    const targetEditBtn = count >= 2 ? allEditButtons.nth(1) : allEditButtons.first();
    await targetEditBtn.click();

    const numInput = page.locator('input[type="number"][min="1"][max="10"]');
    await expect(numInput).toBeVisible({ timeout: 5_000 });

    // Change value to 3
    await numInput.fill('3');
    await expect(numInput).toHaveValue('3');
  });

  test('saving the daily video target persists the updated value', async ({ page }) => {
    await expect(page.getByText('Daily Video Target')).toBeVisible({
      timeout: 10_000,
    });

    const allEditButtons = page.getByRole('button', { name: 'Edit' });
    const count = await allEditButtons.count();
    const targetEditBtn = count >= 2 ? allEditButtons.nth(1) : allEditButtons.first();
    await targetEditBtn.click();

    const numInput = page.locator('input[type="number"][min="1"][max="10"]');
    await expect(numInput).toBeVisible({ timeout: 5_000 });

    // Set value to 5
    await numInput.fill('5');

    // Click Save
    const saveButton = page.getByRole('button', { name: 'Save' }).last();
    await saveButton.click();

    // After save, the edit form should close and the display value should update
    await expect(numInput).not.toBeVisible({ timeout: 5_000 });
    await expect(page.getByText('5 videos per day')).toBeVisible({
      timeout: 10_000,
    });
  });

  test('cancel discards changes to daily video target', async ({ page }) => {
    await expect(page.getByText('Daily Video Target')).toBeVisible({
      timeout: 10_000,
    });

    // Note the current displayed value
    const displayText = page.getByText(/video.* per day/).first();
    const initialText = await displayText.textContent();

    const allEditButtons = page.getByRole('button', { name: 'Edit' });
    const count = await allEditButtons.count();
    const targetEditBtn = count >= 2 ? allEditButtons.nth(1) : allEditButtons.first();
    await targetEditBtn.click();

    const numInput = page.locator('input[type="number"][min="1"][max="10"]');
    await numInput.fill('9');

    // Click Cancel
    await page.getByRole('button', { name: 'Cancel' }).last().click();

    // Input should be gone
    await expect(numInput).not.toBeVisible({ timeout: 5_000 });

    // Original value should be restored in the display
    if (initialText) {
      await expect(page.getByText(initialText.trim())).toBeVisible({
        timeout: 5_000,
      });
    }
  });

  test('daily video target input enforces 1–10 range', async ({ page }) => {
    await expect(page.getByText('Daily Video Target')).toBeVisible({
      timeout: 10_000,
    });

    const allEditButtons = page.getByRole('button', { name: 'Edit' });
    const count = await allEditButtons.count();
    const targetEditBtn = count >= 2 ? allEditButtons.nth(1) : allEditButtons.first();
    await targetEditBtn.click();

    const numInput = page.locator('input[type="number"][min="1"][max="10"]');
    await expect(numInput).toBeVisible({ timeout: 5_000 });

    // Verify HTML min/max attributes
    await expect(numInput).toHaveAttribute('min', '1');
    await expect(numInput).toHaveAttribute('max', '10');
  });
});
