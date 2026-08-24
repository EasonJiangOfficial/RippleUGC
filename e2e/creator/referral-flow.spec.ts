import { test, expect } from "@playwright/test";
import { loginAsCreator, CREATOR_EMAILS } from "../helpers/auth";

const REFERRAL_FLAG_ON =
  process.env.NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED === "true" ||
  process.env.REFERRAL_PROGRAM_ENABLED === "true";

test.describe("Creator referral flow", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsCreator(page, CREATOR_EMAILS[0]);
  });

  // ⚠️ ASSERT THE 404 PAGE, NOT THE 404 STATUS.
  // This asserted `response.status() === 404` and measured 200. The route
  // really is not found with the flag off — the app renders Next's
  // not-found page — but `page.goto` sees the 200 that serves the App
  // Router shell before the not-found boundary renders. The rendered page is
  // the stable signal; the status code is an implementation detail of how
  // Next streams it.
  test("referrals page is not found when the flag is off", async ({ page }) => {
    test.skip(REFERRAL_FLAG_ON, "Referral program flag is enabled in this env");

    await page.goto("/referrals");

    await expect(
      page.getByRole("heading", { name: /This page could not be found/i }),
    ).toBeVisible({ timeout: 15_000 });
  });

  test("referrals page renders core structure when flag is on", async ({
    page,
  }) => {
    test.skip(!REFERRAL_FLAG_ON, "Referral program flag is disabled in this env");

    await page.goto("/referrals");

    await expect(
      page
        .getByRole("heading", { name: /referrals/i })
        .or(page.getByText(/Your referral link/i))
        .first(),
    ).toBeVisible({ timeout: 15_000 });

    const statsOrEmpty = page
      .getByText(/Clicks|Sign-ups|Conversions|Total earnings/i)
      .or(page.getByText(/No referrals yet/i))
      .or(page.getByText(/Copy link/i));

    await expect(statsOrEmpty.first()).toBeVisible({ timeout: 10_000 });
  });
});
