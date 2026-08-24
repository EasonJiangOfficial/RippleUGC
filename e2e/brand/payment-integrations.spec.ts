import { test, expect } from "@playwright/test";
import { loginAsBrand } from "../helpers/auth";

// Smoke-test the Payment Integrations card on /brand/payments. We don't
// submit real credentials — we just verify the UI wires up correctly.
//
// ⚠️ THE PAYPAL HALF OF THIS FILE WAS DELETED, NOT FIXED.
// `components/brand/PaymentIntegrationsCard.tsx:427` reads
// "PayPal connect hidden 2026-07-22 (owner request — provider not working);
// uncomment to restore." The card renders Wise and Stripe and nothing else.
// The old first test asserted a PayPal row, and the old second test opened
// the PayPal connect modal — both were asserting a UI that is commented out
// in the product, so no seeding and no selector could ever reach them.
// `e2e/brand/paypal-oauth.spec.ts` was deleted whole for the same reason.
// Restore both from git history if the PayPal row is ever uncommented.
test.describe("Payment integrations card", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
  });

  test("shows the Wise row with its connection status", async ({ page }) => {
    await page.goto("/brand/payments");

    // Card heading
    await expect(
      page.getByRole("heading", { name: "Payment Integrations" }),
    ).toBeVisible({ timeout: 15_000 });

    // Wise is the one provider a brand can actually connect today.
    await expect(page.getByText("Wise", { exact: true }).first()).toBeVisible();

    // In fresh test state it is "Not connected". If a previous run connected
    // it, the row is still there — assert the status badge exists either way.
    await expect(
      page
        .getByText("Not connected")
        .or(page.getByText("Connected"))
        .first(),
    ).toBeVisible({ timeout: 10_000 });
  });

  test("Connect Wise opens the credential modal", async ({ page }) => {
    await page.goto("/brand/payments");
    await expect(
      page.getByRole("heading", { name: "Payment Integrations" }),
    ).toBeVisible({ timeout: 15_000 });

    const connectBtn = page.getByRole("button", { name: "Connect Wise" });
    // Already connected in this test DB? Then there is no Connect button and
    // there is nothing here to assert.
    test.skip(
      (await connectBtn.count()) === 0,
      "Wise already connected in this test DB",
    );

    await connectBtn.first().click();

    await expect(
      page.getByRole("heading", { name: /Connect Wise/i }),
    ).toBeVisible({ timeout: 5_000 });

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(
      page.getByRole("heading", { name: /Connect Wise/i }),
    ).toBeHidden({ timeout: 5_000 });
  });
});
