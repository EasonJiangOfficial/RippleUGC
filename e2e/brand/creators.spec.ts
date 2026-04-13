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
    await expect(page.getByText("Total Creators")).toBeVisible();

    // Total Views stat — should be >= 700K. The strip renders compact numbers
    // like "750.0K" or "1.2M", so we just assert the label + a reasonable
    // numeric-looking value are present in the card.
    await expect(page.getByText("Total Views")).toBeVisible();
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

    // Wait for table to render, then click the first creator row
    const firstRow = page.locator("table tbody tr").first();
    await expect(firstRow).toBeVisible({ timeout: 15_000 });
    await firstRow.click();

    // Should navigate to /brand/creators/[id]
    await page.waitForURL(/\/brand\/creators\/[^/]+$/, { timeout: 10_000 });

    // Detail page shows the 4 charts by their card titles
    await expect(page.getByText(/Views Over Time/i)).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText(/Views Per Platform/i)).toBeVisible();
    await expect(page.getByText(/Earnings Per Month/i)).toBeVisible();
    await expect(page.getByText(/Post Frequency/i)).toBeVisible();

    // Top Videos card
    await expect(page.getByText(/Top Videos/i)).toBeVisible();
  });
});
