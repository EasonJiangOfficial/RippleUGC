import { test, expect } from "@playwright/test";
import { loginAsBrand } from "../helpers/auth";

// Smoke-test the Payment Integrations card on /brand/payments. We don't
// submit real credentials — we just verify the UI wires up correctly.
test.describe("Payment integrations card", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
  });

  test("shows PayPal and Wise rows with Not connected status", async ({
    page,
  }) => {
    await page.goto("/brand/payments");

    // Card heading
    await expect(
      page.getByRole("heading", { name: "Payment Integrations" }),
    ).toBeVisible({ timeout: 15_000 });

    // Both provider names visible
    await expect(page.getByText("PayPal", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Wise", { exact: true }).first()).toBeVisible();

    // In fresh test state both should be "Not connected". If a test run
    // previously connected one, at least one row should still be visible
    // — so we assert the badge text exists at least once.
    const notConnected = page.getByText("Not connected");
    await expect(notConnected.first()).toBeVisible({ timeout: 10_000 });
  });

  test("clicking Connect on PayPal opens the modal with credential inputs", async ({
    page,
  }) => {
    await page.goto("/brand/payments");
    await expect(
      page.getByRole("heading", { name: "Payment Integrations" }),
    ).toBeVisible({ timeout: 15_000 });

    // The "Connect" button appears on rows where the provider isn't already
    // connected. Scope to the PayPal row via ancestor text match.
    const paypalRow = page
      .locator('div:has(> div:has-text("PayPal"))')
      .filter({ hasText: "Not connected" })
      .first();

    // If PayPal is already connected in this test DB, the Connect button
    // won't exist — skip instead of failing.
    const connectBtn = paypalRow.getByRole("button", { name: /connect/i });
    const hasConnect = await connectBtn.count();
    test.skip(
      hasConnect === 0,
      "PayPal already connected in this test DB — skipping modal assertion",
    );

    await connectBtn.click();

    // Modal opens with title "Connect PayPal" and Client ID + Secret inputs
    await expect(
      page.getByRole("heading", { name: "Connect PayPal" }),
    ).toBeVisible({ timeout: 5_000 });
    await expect(page.getByPlaceholder(/AY/)).toBeVisible();
    await expect(page.getByPlaceholder(/EN/)).toBeVisible();

    // Close via Cancel — modal disappears
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(
      page.getByRole("heading", { name: "Connect PayPal" }),
    ).toBeHidden({ timeout: 5_000 });
  });
});
