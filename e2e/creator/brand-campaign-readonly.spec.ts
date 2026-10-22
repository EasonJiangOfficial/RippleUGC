import { test, expect } from "@playwright/test";
import { loginAsCreator, CREATOR_EMAILS } from "../helpers/auth";
import { openBrandCampaign } from "../helpers/brand-campaign";

// ───────────────────────────────────────────────────────────────────────────
// Creator-side read-only view of brand-controlled campaign fields.
//
// Sarah is a BrandMembership-linked creator. When she opens the brand
// campaign detail page she should see (but not be able to edit):
//   - Revenue Tracking with brand-set base pay (not $0)
//   - A "Set by <brand>" indicator on the Revenue Tracking header
//   - Default Hashtags + Posting Target sections from brand
//   - Payout Info card
//
// The Auto Feedback / Connect Discord / Connect Slack assertions were
// deleted: that UI is gone from the campaign page. See the REMOVED note
// at the bottom of this file.
// ───────────────────────────────────────────────────────────────────────────

test.describe("Creator: brand campaign is read-only", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsCreator(page, CREATOR_EMAILS[0]); // Sarah
    // Was `test.skip` on an anchor that never existed — the brand campaign
    // renders as a Partnered Brands BUTTON, so every test in this file
    // skipped itself while blaming the seed. See helpers/brand-campaign.ts.
    await openBrandCampaign(page);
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

    // Scope to the card. A body-wide `$` scrape plus `test.skip(!match)` was
    // the #1474/#1494 skip class: a layout change made the parse miss and
    // the spec skipped forever while blaming the layout.
    const card = page.getByTestId("revenue-tracking-card");
    await expect(card.getByText("Base pay", { exact: true })).toBeVisible();

    // Seeded `paymentPerVideo` is 25. `PayStructureForm` renders it as
    // `$25.00` (amt()). Zero or missing is a real failure.
    const cardText = await card.innerText();
    const match = cardText.match(/\$([\d,]+(?:\.\d+)?)/);
    expect(match, "Revenue Tracking card has no dollar amount").not.toBeNull();
    const amount = parseFloat(match![1].replace(/,/g, ""));
    expect(amount).toBeGreaterThan(0);
  });

  test("Default Hashtags and Posting Target sections show brand values", async ({
    page,
  }) => {
    await expect(
      page.getByText("Default Hashtags & @mentions", { exact: true }).first(),
    ).toBeVisible({ timeout: 15_000 });

    // Was `/Daily Video Target|Daily target|Video target/i` then a silent
    // `if (count > 0)`. The card is titled "Posting Target"
    // (app/campaigns/[id]/page.tsx) — none of those strings render, so the
    // assertion never ran. Seeded `dailyVideos` is 1. Since 2026-10-21 the
    // section heading "Posting Target" is the only title (the value row no
    // longer repeats it).
    await expect(page.getByText("Posting Target", { exact: true })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText("1 video per day")).toBeVisible();
  });

  test("Payout Info card is present for brand campaign", async ({ page }) => {
    await expect(page.getByText(/How you get paid/i).first()).toBeVisible({
      timeout: 15_000,
    });
  });

  // REMOVED, not retargeted: "Auto Feedback section has no Discord/Slack
  // Connect buttons".
  //
  // The brand-approval Discord/Slack connect UI is gone from
  // app/campaigns/[id]/page.tsx (zero matches). The skip gated on
  // getByText(/feedback|auto feedback|discord|slack/i) and blamed
  // "Pending: brand-scoped messaging routing" — same class as #1494:
  // a selector for a deleted section, reported as expected. The feed
  // that remains is CampaignFeedbackFeed (peer rejection notes), a
  // different surface. Restore from git history if Connect Discord /
  // Connect Slack ever return on this page.
});
