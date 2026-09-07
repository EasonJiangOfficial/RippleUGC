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

  test("Pay Now opens the exact payable fixture for review without sending", async ({ page }) => {
    // Explicit UI response fixture only; no production/local payable-money row.
    await page.route('**/api/brand/payments', async route => {
      if (route.request().method() !== 'GET') return route.abort();
      await route.fulfill({ json: {
        payments: [{ id: 'e2e-payable-review', brandId: 'e2e-brand', creatorId: 'e2e-review-creator',
          campaignId: 'e2e-review-deal', amount: 123.45, currency: 'USD', method: 'WISE',
          provider: null, status: 'PENDING', referenceId: null, providerPayoutId: null,
          approvedAt: null, sentAt: null, confirmedAt: null, note: null, createdAt: new Date().toISOString(),
          creator: { id: 'e2e-review-creator', name: 'Payable review fixture', email: 'review@example.test' },
          campaign: { id: 'e2e-review-deal', name: 'Payable fixture deal' },
          deletedCreatorName: null, deletedCreatorEmail: null, deletedBrandName: null, deletedBrandEmail: null }],
        summary: { totalPaid: 0, totalPending: 123.45, totalFailed: 0 },
      } });
    });
    await page.route('**/api/brand/creators/e2e-review-creator/payout-info', route => route.fulfill({ json: { method: 'WISE', wiseEmail: 'review@example.test' } }));
    await page.route('**/api/brand/integrations', route => route.fulfill({ json: { paypal: null,
      wise: { connected: true, live: false, profileName: 'Local fixture', lastTestedAt: null, lastError: null } } }));
    let sends = 0;
    await page.route('**/api/brand/payments/e2e-payable-review/**', route => { sends += 1; return route.abort(); });
    await page.reload();
    await page.getByRole('tab', { name: 'Payments', exact: true }).click();
    const row = page.getByRole('row').filter({ hasText: 'Payable review fixture' });
    await expect(row).toContainText('$123.45');
    await row.getByRole('button', { name: 'Pay Now', exact: true }).click();
    const modal = page.locator('.glass-panel').filter({ has: page.getByRole('heading', { name: 'Payable review fixture', exact: true }) });
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('Payable fixture deal');
    await expect(modal.getByRole('button', { name: 'Send $123.45 via Wise', exact: true })).toBeEnabled();
    expect(sends).toBe(0);
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(modal).toHaveCount(0);
    expect(sends).toBe(0);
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
