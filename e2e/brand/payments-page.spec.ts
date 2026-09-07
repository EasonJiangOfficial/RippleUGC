import { test, expect } from "@playwright/test";
import { loginAsBrand } from "../helpers/auth";

// Smoke-test the /brand/payments page — tab navigation and the Pay Now
// modal opening (if any payments exist). Doesn't submit the modal.
//
// The tab strip is components/ui/Tabs now (Ripple V2.1), so the two tabs
// carry role="tab" inside a role="tablist" rather than the bare role="button"
// the hand-rolled strip had. Querying by the tab role is the same assertion,
// only stronger: it also pins the a11y contract the primitive introduced.
test.describe("Brand payments page", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
    await page.goto("/brand/payments");
  });

  test("shows Pay Cycles and Payments tabs", async ({ page }) => {
    await expect(
      page.getByRole("tab", { name: "Pay Cycles", exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole("tab", { name: "Payments", exact: true }),
    ).toBeVisible();
  });

  test("switching to Payments tab shows either a table or empty state", async ({
    page,
  }) => {
    await expect(
      page.getByRole("tab", { name: "Pay Cycles", exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await page
      .getByRole("tab", { name: "Payments", exact: true })
      .click();

    // Either the table renders (with status column headers / amount column)
    // or an empty-state message. Accept either.
    const hasTableOrEmpty = page
      .locator("table")
      .or(page.getByText(/no payments/i))
      .or(page.getByText(/nothing to show/i))
      .or(page.getByText(/when payments are created/i));

    await expect(hasTableOrEmpty.first()).toBeVisible({ timeout: 10_000 });
  });

  test("Pay Now modal opens when a payable row exists (otherwise skip)", async ({
    page,
  }) => {
    await page
      .getByRole("tab", { name: "Payments", exact: true })
      .click();

    // Wait for the tab content to settle
    await page.waitForLoadState("networkidle");

    const payNowBtn = page.getByRole("button", { name: /Pay Now/i }).first();
    const count = await payNowBtn.count();

    test.skip(
      count === 0,
      "No payable rows seeded in this test DB — skipping Pay Now modal assertion",
    );

    await payNowBtn.click();

    // The modal renders the creator / amount / provider review. Just
    // assert *some* modal heading/content appeared.
    const modalOpen = page
      .getByText(/pay now/i)
      .or(page.getByText(/confirm payment/i))
      .or(page.getByText(/review/i));
    await expect(modalOpen.first()).toBeVisible({ timeout: 5_000 });
  });

  test("shows Payment Integrations + Pay Cycle + Payment Structure cards", async ({
    page,
  }) => {
    // Payment Integrations sits at the top of /brand/payments
    await expect(
      page.getByRole("heading", { name: "Payment Integrations" }),
    ).toBeVisible({ timeout: 15_000 });

    // Payment Settings block: Pay Cycle heading
    await expect(
      page.getByRole("heading", { name: "Pay Cycle", exact: true }),
    ).toBeVisible({ timeout: 10_000 });

    // Payment Structure heading
    await expect(
      page.getByRole("heading", { name: "Payment Structure" }),
    ).toBeVisible();
  });

  test("switching between Pay Cycles and Payments tabs changes content", async ({
    page,
  }) => {
    const payCyclesTab = page.getByRole("tab", {
      name: "Pay Cycles",
      exact: true,
    });
    const paymentsTab = page.getByRole("tab", {
      name: "Payments",
      exact: true,
    });

    await expect(payCyclesTab).toBeVisible({ timeout: 15_000 });

    // Click the Payments tab
    await paymentsTab.click();
    await page.waitForLoadState("networkidle");

    // Click the Pay Cycles tab — something should re-render. We assert the
    // "New Pay Cycle" control reappears which is scoped to that tab.
    await payCyclesTab.click();
    await expect(
      page.getByRole("button", { name: /New Pay Cycle/i }).first(),
    ).toBeVisible({ timeout: 10_000 });
  });
});
