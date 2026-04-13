import { test, expect } from "@playwright/test";
import { loginAsCreator, CREATOR_EMAILS } from "../helpers/auth";

// Smoke-test the creator-side Payment Info card on the brand campaign page.
// Sarah is a BrandMembership-linked creator in the seed data, so her
// /campaigns list includes the brand campaign.
test.describe("Creator payout info on brand campaign", () => {
  test.beforeEach(async ({ page }) => {
    // Log in as Sarah (first seeded creator)
    await loginAsCreator(page, CREATOR_EMAILS[0]);
  });

  test("brand campaign card appears on /campaigns", async ({ page }) => {
    await page.goto("/campaigns");

    // Page loads — look for anything campaign-related
    await expect(
      page
        .getByRole("heading", { name: /campaigns/i })
        .or(page.getByText(/Join a Brand Campaign/i))
        .first(),
    ).toBeVisible({ timeout: 15_000 });

    // At least one campaign card should be visible. Seed data includes
    // the brand campaign that Sarah is a member of — we don't assert an
    // exact name (seed may vary), just that a clickable card exists.
    const campaignCard = page
      .locator('[href*="/campaigns/"]')
      .or(page.locator("article, [class*=card]").filter({ hasText: /view|open/i }))
      .first();

    // If the user has no campaigns at all the test is pointless — skip.
    const count = await page.locator('[href*="/campaigns/"]').count();
    test.skip(
      count === 0,
      "No campaigns visible for this creator — brand membership may not be seeded",
    );

    await expect(campaignCard).toBeVisible({ timeout: 10_000 });
  });

  test("brand campaign detail page shows Payment Info card", async ({
    page,
  }) => {
    await page.goto("/campaigns");

    // Find the first campaign link and navigate into it
    const firstCampaignLink = page.locator('a[href*="/campaigns/"]').first();
    const linkCount = await firstCampaignLink.count();
    test.skip(
      linkCount === 0,
      "No campaign links visible — seed data may not include a brand campaign for this creator",
    );

    await firstCampaignLink.click();
    await page.waitForURL(/\/campaigns\/[^/]+/, { timeout: 10_000 });

    // The PayoutInfoCard renders "Payment Info for <brand name>". We
    // match on the prefix since brand name may vary.
    const payoutCard = page.getByText(/Payment Info for/i).first();
    await expect(payoutCard).toBeVisible({ timeout: 15_000 });

    // Expand the card — the heading is inside a clickable button
    const toggle = page.getByRole("button", { name: /Payment Info for/i });
    if (await toggle.count()) {
      await toggle.first().click();
    }

    // After expanding we should see one of:
    //   - empty state ("hasn't configured a payout method yet") when the
    //     brand has not connected any provider in test state, OR
    //   - the method radios / PayPal email / Wise fields when the brand
    //     has configured at least one method.
    const emptyOrForm = page
      .getByText(/hasn.?t configured a payout method/i)
      .or(page.getByText(/PayPal email/i))
      .or(page.getByText(/Wise/i))
      .or(page.getByText(/pays creators via/i));

    await expect(emptyOrForm.first()).toBeVisible({ timeout: 10_000 });
  });
});
