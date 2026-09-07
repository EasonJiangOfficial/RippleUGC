import { test, expect } from "@playwright/test";
import { loginAsCreator, CREATOR_EMAILS } from "../helpers/auth";
import { openBrandCampaign } from "../helpers/brand-campaign";
import { openPlannerSlideout } from "../helpers";
import { seedBrandPlannerFixture, cleanupBrandPlannerFixture } from "../helpers/brand-planner-fixture";

// ───────────────────────────────────────────────────────────────────────────
// Creator post-creation slideout — fields controlled by the brand should be
// pre-populated with brand values.
//
// Asserts:
//   - Hashtags pre-populate from the brand's exact default hashtags
//
// NOTE: the feedback / approval toggle assertion was removed along with the
// brand-approval system (Discord/Slack + required-feedback + on-site approval).
// ───────────────────────────────────────────────────────────────────────────

test.describe("Creator: brand defaults in a new planner draft", () => {
  test.beforeAll(seedBrandPlannerFixture);
  test.afterAll(cleanupBrandPlannerFixture);
  test.beforeEach(async ({ page }) => {
    await loginAsCreator(page, CREATOR_EMAILS[0]); // Sarah
    // See helpers/brand-campaign.ts — the old anchor locator matched nothing
    // and this file skipped itself every run.
    await openBrandCampaign(page);
  });

  test("a blank draft inherits the selected brand campaign hashtags", async ({
    page,
  }) => {
    const response = await page.request.get("/api/campaigns");
    expect(response.ok()).toBe(true);
    const campaigns = await response.json() as Array<{ brandId: string | null; defaultHashtags: string | null }>;
    const brandCampaign = campaigns.find(campaign => campaign.brandId);
    expect(brandCampaign?.defaultHashtags).toMatch(/#\w+/);
    expect(await openPlannerSlideout(page), "Seeded brand planner draft must exist").toBe(true);
    await expect(page.getByPlaceholder("#brand #marketing #ugc")).toHaveValue(brandCampaign!.defaultHashtags!);
  });
});
