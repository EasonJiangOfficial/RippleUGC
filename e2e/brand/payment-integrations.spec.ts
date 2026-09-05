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

  test("shows the Wise row with its connection status, or the gated-off copy", async ({
    page,
  }) => {
    await page.goto("/brand/payments");

    await expect(
      page.getByRole("heading", { name: "Payment Integrations" }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByTestId("payment-integrations-loading"),
    ).toHaveCount(0, { timeout: 15_000 });

    // Gate OFF (PaymentIntegrationsCard when `gate.wiseAllowed` is not true)
    // renders "Automated payouts aren't enabled..." with no Wise row. The old
    // assertion required the Wise row and then skipped Connect as
    // "already connected" — a skip that blamed the fixture for a gated-off
    // card. Assert whichever state the env actually renders.
    const wiseRow = page.getByText("Wise", { exact: true }).first();
    const gatedCopy = page.getByText(/Automated payouts aren't enabled/i);
    await expect(wiseRow.or(gatedCopy).first()).toBeVisible({ timeout: 10_000 });

    if ((await wiseRow.count()) > 0) {
      await expect(
        page
          .getByText("Not connected")
          .or(page.getByText("Connected"))
          .first(),
      ).toBeVisible({ timeout: 10_000 });
    }
  });

  test("Connect Wise opens the credential modal", async ({ page }) => {
    await page.goto("/brand/payments");
    await expect(
      page.getByRole("heading", { name: "Payment Integrations" }),
    ).toBeVisible({ timeout: 15_000 });
    // The spinner state renders the SAME heading, so the heading alone is not
    // "the card has decided". Counting "Connect Wise" while the two probes are
    // still in flight returns 0 and sends this test down the gated-off branch
    // against a card that then renders the button.
    await expect(
      page.getByTestId("payment-integrations-loading"),
    ).toHaveCount(0, { timeout: 15_000 });

    const connectBtn = page.getByRole("button", { name: "Connect Wise" });
    if ((await connectBtn.count()) > 0) {
      await connectBtn.first().click();

      await expect(
        page.getByRole("heading", { name: /Connect Wise/i }),
      ).toBeVisible({ timeout: 5_000 });

      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(
        page.getByRole("heading", { name: /Connect Wise/i }),
      ).toBeHidden({ timeout: 5_000 });
      return;
    }

    // No Connect button. Either the rail is gated off, or this DB already
    // connected Wise. Both are real states — name them, don't blame the
    // fixture for a missing button.
    const disconnectBtn = page.getByRole("button", { name: "Disconnect" });
    if ((await disconnectBtn.count()) > 0) {
      test.skip(true, "Wise already connected in this test DB");
      return;
    }

    await expect(
      page.getByText(/Automated payouts aren't enabled/i),
    ).toBeVisible();
  });
});
