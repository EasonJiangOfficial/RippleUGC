import { test, expect } from "@playwright/test";
import { loginAsCreator, CREATOR_EMAILS } from "../helpers/auth";

const REFERRAL_FLAG_ON =
  process.env.NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED === "true" ||
  process.env.REFERRAL_PROGRAM_ENABLED === "true";

test.describe("Creator referral flow", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsCreator(page, CREATOR_EMAILS[0]);
  });

  test("referrals page 404s when program flag is off", async ({ page }) => {
    test.skip(REFERRAL_FLAG_ON, "Referral program flag is enabled in this env");

    const response = await page.goto("/referrals");
    expect(response?.status()).toBe(404);
  });

  test("referrals page renders core structure when flag is on", async ({
    page,
  }) => {
    test.skip(!REFERRAL_FLAG_ON, "Referral program flag is disabled in this env");

    await page.goto("/referrals");

    await expect(
      page
        .getByRole("heading", { name: /referrals/i })
        .or(page.getByText(/Referral link/i))
        .first(),
    ).toBeVisible({ timeout: 15_000 });

    const statsOrEmpty = page
      .getByText(/Clicks|Signups|Conversions|Earnings/i)
      .or(page.getByText(/No referrals yet/i))
      .or(page.getByText(/Copy link/i));

    await expect(statsOrEmpty.first()).toBeVisible({ timeout: 10_000 });
  });
});
