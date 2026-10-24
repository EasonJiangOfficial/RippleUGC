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

  test("clicking a creator row navigates to /brand/creators/[id] with the coach layout", async ({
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

    // 2026-10-23 ruling (coach creator page): the identity block, the combined
    // Videos card and the daily target calendar replace the header card, the
    // "Views over time" / "Views by platform" charts and the Top videos card.
    // The brand-only cards below them keep their titles.
    await expect(page.getByTestId("creator-identity")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Videos", exact: true }).first()).toBeVisible();
    await expect(page.getByTestId("creator-videos-card")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Video targets" })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Earnings over time" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Posting Cadence" }),
    ).toBeVisible();

    for (const gone of ["Views over time", "Views by platform", "Top videos"]) {
      await expect(page.getByRole("heading", { name: gone })).toHaveCount(0);
    }
  });
});
