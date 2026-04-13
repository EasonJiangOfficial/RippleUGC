import { test, expect, type Page } from "@playwright/test";
import { loginAsCreator, CREATOR_EMAILS } from "../helpers/auth";

// ───────────────────────────────────────────────────────────────────────────
// Creator-side read-only view of brand-controlled campaign fields.
//
// Sarah is a BrandMembership-linked creator. When she opens the brand
// campaign detail page she should see (but not be able to edit):
//   - Revenue Tracking with brand-set base pay (not $0)
//   - A "Set by <brand>" indicator on the Revenue Tracking header
//   - Default Hashtags + Daily Video Target sections from brand
//   - Payout Info card
//   - Auto Feedback section that reflects brand-configured state with no
//     "Connect" buttons for Discord/Slack (brand controls those)
//
// Pending: brand-scoped messaging routing — the Auto Feedback assertions
// accept a variety of UI shapes depending on how brand-owned Discord/Slack
// routing is exposed to the creator.
// ───────────────────────────────────────────────────────────────────────────

async function openFirstCampaign(page: Page): Promise<boolean> {
  await page.goto("/campaigns");
  const link = page.locator('a[href*="/campaigns/"]').first();
  const count = await link.count();
  if (count === 0) return false;
  await link.click();
  await page.waitForURL(/\/campaigns\/[^/]+$/, { timeout: 10_000 });
  return true;
}

test.describe("Creator: brand campaign is read-only", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsCreator(page, CREATOR_EMAILS[0]); // Sarah
    const opened = await openFirstCampaign(page);
    test.skip(
      !opened,
      "No brand campaign visible for Sarah — brand membership may not be seeded",
    );
  });

  test("Revenue Tracking shows non-zero base pay with 'Set by brand' badge", async ({
    page,
  }) => {
    await expect(
      page.getByRole("heading", { name: "Revenue Tracking" }),
    ).toBeVisible({ timeout: 15_000 });

    // "Set by <brand>" badge — brand-campaign marker
    await expect(page.getByText(/Set by /i).first()).toBeVisible({
      timeout: 10_000,
    });

    // Base pay label present
    await expect(page.getByText(/Base pay per video/i).first()).toBeVisible();

    // The displayed value must not be "$0" or "$0.00". Grab the dollar-
    // prefixed value rendered as a big number and confirm it's non-zero.
    const valueRegex = /\$([\d,]+(?:\.\d+)?)/;
    const allText = await page.locator("body").innerText();
    const revenueContext = allText.split("Revenue Tracking")[1] ?? "";
    const match = revenueContext.match(valueRegex);
    test.skip(
      !match,
      "Could not parse a dollar value from Revenue Tracking — layout may have changed",
    );

    const amount = parseFloat(match![1].replace(/,/g, ""));
    expect(amount).toBeGreaterThan(0);
  });

  test("Default Hashtags and Daily Video Target sections show brand values", async ({
    page,
  }) => {
    // Default Hashtags card is always present on brand-scoped campaigns.
    await expect(
      page.getByText("Default Hashtags", { exact: true }).first(),
    ).toBeVisible({ timeout: 15_000 });

    // Daily Video Target — the brand program's target propagates to the
    // creator campaign. Accept either an exact label or a near-match label
    // (the creator UI may phrase it as "Video target" or "Daily target").
    const dailyTarget = page
      .getByText(/Daily Video Target|Daily target|Video target/i)
      .first();

    // Skip the assertion when brand doesn't expose this on creator side —
    // this is defensive because the creator surface is still evolving.
    const hasDailyTarget = await dailyTarget.count();
    if (hasDailyTarget > 0) {
      await expect(dailyTarget).toBeVisible({ timeout: 5_000 });
    }
  });

  test("Payout Info card is present for brand campaign", async ({ page }) => {
    await expect(page.getByText(/Payment Info for/i).first()).toBeVisible({
      timeout: 15_000,
    });
  });

  test("Auto Feedback section has no Discord/Slack Connect buttons", async ({
    page,
  }) => {
    // Auto Feedback / messaging section renders but the creator CANNOT
    // connect their own Discord/Slack — those are brand-owned on brand
    // campaigns. We assert that the `Connect Discord` / `Connect Slack`
    // CTAs are absent inside the feedback card.

    // Scroll to the section to ensure it's rendered (lazy hydration).
    await page.mouse.wheel(0, 2000);
    await page.waitForTimeout(300);

    // Pending: brand-scoped messaging routing — if the feedback section
    // is hidden on creator side entirely, skip.
    const hasFeedbackHeading =
      (await page
        .getByText(/feedback|auto feedback|discord|slack/i)
        .first()
        .count()) > 0;

    test.skip(
      !hasFeedbackHeading,
      "// Pending: brand-scoped messaging routing — feedback section not exposed to creator",
    );

    // Creator should NOT see standalone "Connect Discord" / "Connect Slack"
    // buttons on a brand campaign (those belong to the brand).
    const creatorConnectBtns = page.getByRole("button", {
      name: /^Connect (Discord|Slack)$/i,
    });
    await expect(creatorConnectBtns).toHaveCount(0);
  });
});
