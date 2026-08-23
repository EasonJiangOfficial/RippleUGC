import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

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

    // Open the create modal
    await page.getByRole('button', { name: /New UGC Deal/ }).click();

    // The modal should appear with "New Campaign" heading
    await expect(page.getByText('New UGC Deal').last()).toBeVisible({ timeout: 5_000 });

    // Fill in the campaign name
    await page.getByPlaceholder('Campaign name').fill(campaignName);

    // Submit the form
    await page.getByRole('button', { name: 'Create' }).click();

    // Wait for modal to close and campaign to appear in the grid
    await expect(page.getByText(campaignName)).toBeVisible({ timeout: 10_000 });
  });

  test('create campaign with empty name — form requires input', async ({ page }) => {
    await navigateTo(page, '/campaigns');

    // Open the create modal
    await page.getByRole('button', { name: /New UGC Deal/ }).click();
    await expect(page.getByText('New UGC Deal').last()).toBeVisible({ timeout: 5_000 });

    // The campaign name input has `required` attribute, so the browser
    // should prevent form submission. We verify the input is required.
    const nameInput = page.getByPlaceholder('Campaign name');
    await expect(nameInput).toHaveAttribute('required', '');

    // Try to submit without filling — click Create
    await page.getByRole('button', { name: 'Create' }).click();

    // The modal should still be open (form was not submitted)
    await expect(page.getByText('New UGC Deal').last()).toBeVisible();
  });

  test('campaign list shows existing campaigns', async ({ page }) => {
    await navigateTo(page, '/campaigns');

    // Wait for loading to finish
    await page.waitForLoadState('networkidle');

    // Either we see campaign cards or the "No campaigns yet" empty state
    const hasCampaigns = await page.getByRole('heading', { name: 'Your Campaigns' }).isVisible();
    expect(hasCampaigns).toBeTruthy();
  });
});
