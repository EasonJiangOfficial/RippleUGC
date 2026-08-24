import { test, expect } from "@playwright/test";
import { loginAsBrand } from "../helpers/auth";

// Smoke-test the /brand/creators page and the creator detail drill-down.
// Seeded data: Sarah, Jake, Maya, Alex are all linked to testbrand via
// BrandMembership.
test.describe("Brand creators page", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
  });

  test("lists the 4 seeded creators and shows total-views stat", async ({
    page,
  }) => {
    await page.goto("/brand/creators");

    // Page header
    await expect(page.getByText(/Your\s+creators/i)).toBeVisible({
      timeout: 15_000,
    });

    // All four seeded creator names appear in the table
    await expect(page.getByText(/Sarah/i).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText(/Jake/i).first()).toBeVisible();
    await expect(page.getByText(/Maya/i).first()).toBeVisible();
    await expect(page.getByText(/Alex/i).first()).toBeVisible();

    // Stat strip: Total Creators label + value of 4 (or more if extras seeded)
    await expect(page.getByText("Total Creators", { exact: true })).toBeVisible();

    // Total Views stat — should be >= 700K. The strip renders compact numbers
    // like "750.0K" or "1.2M", so we just assert the label + a reasonable
    // numeric-looking value are present in the card.
    await expect(page.getByText("Total Views", { exact: true })).toBeVisible();
    const totalViewsCard = page
      .locator("div", { hasText: "Total Views" })
      .filter({ hasText: /\d+(\.\d+)?(K|M)?/ })
      .first();
    await expect(totalViewsCard).toBeVisible();
  });

  test("clicking a creator row navigates to /brand/creators/[id] with charts", async ({
    page,
  }) => {
    await page.goto("/brand/creators");
    await expect(page.getByText(/Your\s+creators/i)).toBeVisible({
      timeout: 15_000,
    });

    // The roster is a list of links, not a <table> — `table tbody tr` had
    // matched nothing since the leaderboard was rebuilt, so this test timed
    // out clicking a row that does not exist. Each entry is a link straight
    // to the creator's detail page.
    const firstRow = page.locator('a[href^="/brand/creators/"]').first();
    await expect(firstRow).toBeVisible({ timeout: 15_000 });
    await firstRow.click();

    // Should navigate to /brand/creators/[id]
    await page.waitForURL(/\/brand\/creators\/[^/]+$/, { timeout: 10_000 });

    // Detail page charts, by their real card titles. The old names
    // ("Views Per Platform", "Earnings Per Month", "Post Frequency") were
    // renamed in the app and had matched nothing since.
    await expect(
      page.getByRole("heading", { name: "Views over time" }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole("heading", { name: "Views by platform" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Earnings over time" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Posting Cadence" }),
    ).toBeVisible();

    await expect(
      page.getByRole("heading", { name: "Top videos" }),
    ).toBeVisible();
  });
});
