import { test, expect } from "@playwright/test";
import { loginAsCreator, CREATOR_EMAILS } from "../helpers/auth";
import { openBrandCampaign, seededBrandCampaign } from "../helpers/brand-campaign";

// Smoke-test the creator-side Payment Info card on the brand campaign page.
// Sarah is a BrandMembership-linked creator in the seed data, so her UGC
// Deals page lists the brand campaign under "Partnered Brands".
test.describe("Creator payout info on brand campaign", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsCreator(page, CREATOR_EMAILS[0]);
  });

  test("brand campaign card appears on the UGC Deals page", async ({ page }) => {
    await page.goto("/campaigns");

    // ⚠️ The page is headed "UGC Deals". This asserted a /campaigns/i heading
    // and a "Join a Brand Campaign" string, neither of which the page renders
    // any more, so it failed before it ever looked for the campaign.
    await expect(
      page.getByRole("heading", { name: "UGC Deals", level: 1 }),
    ).toBeVisible({ timeout: 15_000 });

    const campaign = await seededBrandCampaign(page);
    // The seeded brand campaign renders under "Partnered Brands".
    await expect(
      page.getByRole("heading", { name: "Partnered Brands" }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByRole("button").filter({ has: page.getByRole("heading", { name: campaign.name, exact: true }) }),
    ).toBeVisible({ timeout: 10_000 });
  });

  test("brand campaign detail page shows Payment Info card", async ({
    page,
  }) => {
    await openBrandCampaign(page);

    // components/creator/PayoutInfoCard.tsx renders "How you get paid — <brand name>".
    const payoutCard = page.getByText(/How you get paid/i).first();
    await expect(payoutCard).toBeVisible({ timeout: 15_000 });

    // Expand the card — the heading is inside a clickable button
    const toggle = page.getByRole("button", { name: /How you get paid/i });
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
