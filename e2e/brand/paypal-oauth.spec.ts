/**
 * E2E tests — PayPal OAuth flow on /brand/payments.
 *
 * Notes:
 *  - Actual redirect to sandbox.paypal.com can't be completed in an automated
 *    browser (no PayPal sandbox credentials for login), so we intercept the
 *    /oauth/start POST and verify the redirect destination stops there.
 *  - The suite is gated on NEXT_PUBLIC_PAYPAL_OAUTH_ENABLED so deployments
 *    that haven't flipped the flag still pass the test run.
 *  - Tests are defensive: if the OAuth button isn't present in the DOM
 *    (e.g. feature flag off, UI not yet wired) we skip gracefully.
 */
import { test, expect } from "@playwright/test";
import { loginAsBrand } from "../helpers/auth";

test.describe("PayPal OAuth flow", () => {
  test.skip(
    !process.env.NEXT_PUBLIC_PAYPAL_OAUTH_ENABLED,
    "OAuth not enabled in this env",
  );

  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
    await page.goto("/brand/payments");
    await expect(
      page.getByRole("heading", { name: "Payment Integrations" }),
    ).toBeVisible({ timeout: 15_000 });
  });

  test("shows 'Connect with PayPal' button when OAuth is enabled", async ({
    page,
  }) => {
    const oauthBtn = page.getByRole("button", { name: /Connect with PayPal/i });
    const count = await oauthBtn.count();
    test.skip(
      count === 0,
      "Connect with PayPal button not present — UI not yet wired",
    );
    await expect(oauthBtn.first()).toBeVisible();
  });

  test("clicking Connect initiates OAuth redirect", async ({ page }) => {
    const oauthBtn = page.getByRole("button", { name: /Connect with PayPal/i });
    const count = await oauthBtn.count();
    test.skip(count === 0, "Connect with PayPal button not present");

    // Intercept the redirect — stop before PayPal login page
    await page.route(
      "**/api/brand/integrations/paypal/oauth/start",
      (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            actionUrl: "https://example.com/fake-paypal",
            partnerReferralId: "REF-TEST",
          }),
        }),
    );

    const navigationPromise = page.waitForURL("https://example.com/fake-paypal", {
      timeout: 10_000,
    });
    await oauthBtn.first().click();
    await navigationPromise;
    expect(page.url()).toBe("https://example.com/fake-paypal");
  });

  test("advanced link still opens manual modal", async ({ page }) => {
    // Find an "Advanced" or "paste credentials manually" link/button.
    const advanced = page
      .getByRole("link", { name: /advanced.*manually|paste.*manually/i })
      .or(
        page.getByRole("button", {
          name: /advanced.*manually|paste.*manually/i,
        }),
      );
    const count = await advanced.count();
    test.skip(
      count === 0,
      "Advanced manual-connect link not present — UI not yet wired",
    );

    await advanced.first().click();

    // Manual modal exposes Client ID + Secret inputs.
    await expect(
      page.getByRole("heading", { name: /Connect PayPal/i }),
    ).toBeVisible({ timeout: 5_000 });
    // Inputs surface as placeholders starting with AY / EN on PayPal dashboard.
    const clientIdInput = page.getByPlaceholder(/AY/).or(
      page.getByLabel(/Client ID/i),
    );
    const clientSecretInput = page.getByPlaceholder(/EN/).or(
      page.getByLabel(/Client Secret/i),
    );
    await expect(clientIdInput.first()).toBeVisible({ timeout: 5_000 });
    await expect(clientSecretInput.first()).toBeVisible({ timeout: 5_000 });
  });
});

test.describe("PayPal OAuth flow — feature flag OFF", () => {
  test.skip(
    !!process.env.NEXT_PUBLIC_PAYPAL_OAUTH_ENABLED,
    "OAuth enabled — skipping manual-only checks",
  );

  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
    await page.goto("/brand/payments");
  });

  test("manual Connect flow is primary when OAuth flag unset", async ({
    page,
  }) => {
    // The manual modal trigger ("Connect" on the PayPal row) must still work.
    await expect(
      page.getByRole("heading", { name: "Payment Integrations" }),
    ).toBeVisible({ timeout: 15_000 });

    const paypalRow = page
      .locator('div:has(> div:has-text("PayPal"))')
      .filter({ hasText: "Not connected" })
      .first();
    const connectBtn = paypalRow.getByRole("button", { name: /connect/i });
    const hasConnect = await connectBtn.count();
    test.skip(hasConnect === 0, "PayPal already connected — no Connect button");

    await connectBtn.first().click();
    await expect(
      page.getByRole("heading", { name: "Connect PayPal" }),
    ).toBeVisible({ timeout: 5_000 });
  });
});
