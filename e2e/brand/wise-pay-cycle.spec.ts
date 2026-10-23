/**
 * Opt-in browser contracts for pay-cycle UI (WISE_E2E=1).
 * Funding-preview, close and integration responses are explicit page.route
 * fixtures. These verify rendering, duplicate-click and recovery behavior,
 * not real Wise requests or settlement. The separate wise-fake-server suite
 * verifies the local provider fixture itself.
 *
 * Rebased 2026-09-07 after the opt-in run exposed stale wave-1 assertions.
 * The owner-removed PayoutMethodSelector has no mounted app caller, so its
 * three obsolete browser tests were retired; component and API tests retain
 * their contracts. Do not recreate that removed product surface for a test.
 * Provider-side settlement remains outside these local browser contracts.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { loginAsBrand, BRAND_EMAIL } from "../helpers/auth";
import { withPrisma } from "../helpers/db";
const WISE_E2E = process.env.WISE_E2E === "1";

test.skip(
  !WISE_E2E,
  "WISE_E2E=1 not set — the Wise launch E2E suite is opt-in (WISE-DESIGN-SPEC.md §7.9). Skipping loudly, not silently: set WISE_E2E=1 to run.",
);

// ─── Fixtures: a wrong-cycle-guardrail-safe OPEN cycle + route mock builders ─
//
// `findWrongCycleSuggestion` (app/brand/payments/page.tsx) traps a click on a
// cycle that "just started" (< 48h old) IF another OPEN cycle already ended.
// periodStart 20 days ago safely avoids that trap regardless of how many
// mocked cycles a given test uses.

const CYCLE_ID = "cyc_wise_e2e_0001";
const CAMPAIGN_ID = "camp_wise_e2e_0001";

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}
function daysFromNowIso(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

interface MockCycleOpts {
  totalOwed?: number;
}

function mockOpenCycle(opts: MockCycleOpts = {}) {
  return {
    id: CYCLE_ID,
    campaignId: CAMPAIGN_ID,
    frequency: "MONTHLY",
    periodStart: daysAgoIso(20),
    periodEnd: daysFromNowIso(10),
    status: "OPEN",
    totalAmount: opts.totalOwed ?? 450,
    totalOwed: opts.totalOwed ?? 450,
    closedAt: null,
    campaign: { name: "Wise E2E Campaign", color: "#2563eb" },
    entries: [],
    latestViewSnapshot: null,
  };
}

/** Mocks GET /api/brand/pay-cycles to return exactly one OPEN cycle, deterministically. */
async function mockPayCycleList(page: Page, opts: MockCycleOpts = {}) {
  await page.route("**/api/brand/pay-cycles", async (route: Route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({ json: [mockOpenCycle(opts)] });
  });
}

interface PayoutMethodMock {
  method: "STRIPE_CONNECT" | "WISE";
  hasConnectedWise: boolean;
  hasActiveConnectFunding: boolean;
  stripeConnectEnabled?: boolean;
  wisePayoutsEnabled?: boolean;
}

/**
 * Mocks GET/PATCH /api/brand/payout-method. Returns a call log for PATCH so
 * tests can assert exactly what the client persisted, and a mutable `state`
 * so a test can flip `method` after a successful PATCH the way the real
 * server would.
 */
function mockPayoutMethod(page: Page, initial: PayoutMethodMock) {
  const state: PayoutMethodMock = { ...initial };
  const patchCalls: Array<{ method: string }> = [];
  let patchResponder: ((body: { method: string }) => { status: number; json: unknown }) | null =
    null;

  const setPatchResponder = (
    fn: (body: { method: string }) => { status: number; json: unknown },
  ) => {
    patchResponder = fn;
  };

  const install = async () => {
    await page.route("**/api/brand/payout-method", async (route: Route) => {
      const req = route.request();
      if (req.method() === "GET") {
        await route.fulfill({
          json: {
            method: state.method,
            hasConnectedWise: state.hasConnectedWise,
            hasActiveConnectFunding: state.hasActiveConnectFunding,
            stripeConnectEnabled: state.stripeConnectEnabled ?? true,
            wisePayoutsEnabled: state.wisePayoutsEnabled ?? true,
          },
        });
        return;
      }
      if (req.method() === "PATCH") {
        const body = req.postDataJSON() as { method: string };
        patchCalls.push(body);
        if (patchResponder) {
          const { status, json } = patchResponder(body);
          await route.fulfill({ status, json });
          return;
        }
        // Default: succeed, persist the new method (mirrors the real route).
        state.method = body.method as PayoutMethodMock["method"];
        await route.fulfill({ json: { ok: true, method: state.method } });
        return;
      }
      await route.continue();
    });
  };

  return { install, state, patchCalls, setPatchResponder };
}

type FundingPreviewScenario =
  | {
      route: "WISE_BATCH";
      wiseEligibleTotalCents: number;
      eligibleCount: number;
      ineligibleCount: number;
      digest: string;
      availableBalanceCents: number | null;
      balanceState: "sufficient" | "insufficient" | "unknown";
    }
  | {
      route: "CONNECT";
      // `null` mirrors the real funding-preview route's explicit no-fundable-
      // creators fallback (`{ route: "CONNECT", breakdown: null, totalDebitCents: 0 }`).
      breakdown: {
        creatorAmountCents: number;
        achFeeCents: number;
        payoutFeesCents: number;
        crossBorderFeesCents: number;
        fxEstimateCents: number;
      } | null;
      totalDebitCents: number;
    }
  | {
      route: "LEGACY_MANUAL";
      chosenMethod: "STRIPE_CONNECT" | "WISE";
      wiseEligibleTotalCents: number;
      eligibleCount: number;
      ineligibleCount: number;
      digest: string;
    };

/**
 * Mocks GET /api/brand/pay-cycles/:id/funding-preview with a QUEUE of
 * scenarios consumed in order (last one repeats) — enough to script a 409
 * drift where the SECOND preview differs from the first. Returns the request
 * count so a test can assert "the preview was re-fetched after a 409".
 */
function mockFundingPreview(page: Page, scenarios: FundingPreviewScenario[]) {
  let callCount = 0;
  const install = async () => {
    await page.route("**/api/brand/pay-cycles/*/funding-preview", async (route: Route) => {
      const scenario = scenarios[Math.min(callCount, scenarios.length - 1)];
      callCount += 1;
      await route.fulfill({ json: scenario });
    });
  };
  return { install, callCount: () => callCount };
}

type CloseScenario =
  | { status: 200; json: { closed: true } }
  | { status: 409; json: { error: string; code: "ROUTE_DRIFT" | "DEBIT_DRIFT" | "PREVIEW_REQUIRED" } }
  | { status: 500; json: { error: string } };

/** Mocks POST /api/brand/pay-cycles/:id/close with a QUEUE of responses (last one repeats). */
function mockClose(page: Page, scenarios: CloseScenario[], delayMs = 0) {
  let callCount = 0;
  const install = async () => {
    await page.route("**/api/brand/pay-cycles/*/close", async (route: Route) => {
      if (route.request().method() !== "POST") return route.continue();
      const scenario = scenarios[Math.min(callCount, scenarios.length - 1)];
      callCount += 1;
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      await route.fulfill({ status: scenario.status, json: scenario.json });
    });
  };
  return { install, callCount: () => callCount };
}

async function openCloseCycleModal(page: Page) {
  await page.goto("/brand/payments");
  await expect(
    page.getByRole("heading", { name: "Payment Integrations" }),
  ).toBeVisible({ timeout: 15_000 });
  // The collapsed row header doesn't render the campaign NAME as text — only
  // formatCycleRange(...) (a date range) + this status line, which is unique
  // to an OPEN cycle ("Locked owed" is the CLOSED/PAID variant). Clicking it
  // bubbles to the enclosing row <button> (setExpandedId toggle).
  await page.getByText("Live accrued owed").click();
  const closeBtn = page.getByRole("button", { name: /^Close( and Pay)? Cycle$/ });
  await expect(closeBtn.first()).toBeVisible({ timeout: 10_000 });
  await closeBtn.first().click();
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 5_000 });
}

// ─── Active journeys ──────────────────────────────────────────────────────

test.describe("Wise pay-cycle close-confirm journeys", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
  });

  test("WISE_BATCH, sufficient balance, mixed eligibility: 'Close and Pay Cycle' + eligible total + manual-remainder line", async ({
    page,
  }) => {
    await mockPayCycleList(page);
    await mockPayoutMethod(page, {
      method: "WISE",
      hasConnectedWise: true,
      hasActiveConnectFunding: false,
    }).install();
    await mockFundingPreview(page, [
      {
        route: "WISE_BATCH",
        // Deliberately DISTINCT from mockOpenCycle's totalOwed ($450.00) so
        // the top summary line and this eligible-total line can't collide
        // under Playwright's strict-mode text matching.
        wiseEligibleTotalCents: 42_000,
        eligibleCount: 3,
        ineligibleCount: 2,
        digest: "digest-v1",
        availableBalanceCents: 60_000,
        balanceState: "sufficient",
      },
    ]).install();

    await openCloseCycleModal(page);

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Close and Pay Cycle" })).toBeEnabled({
      timeout: 5_000,
    });
    await expect(dialog.getByText(/paid automatically from your.*Wise balance/i)).toBeVisible();
    await expect(dialog.getByText(/Wise available:.*\$600\.00.*sufficient/i)).toBeVisible();
    // The WISE-eligible total (wiseSplit.wiseEligibleTotalCents = $420.00),
    // rendered inline in the "make sure it covers $X" sentence — distinct
    // from the cycle's totalOwed ($450.00) shown in the summary line above it.
    await expect(dialog.getByText("$420.00")).toBeVisible();
    await expect(dialog.getByText("$450.00")).toBeVisible();
    // The manual-payout remainder line (Codex F8 / lib/brand/close-cycle-label.ts).
    await expect(
      dialog.getByText("2 creators using other payout methods will remain for manual payout."),
    ).toBeVisible();
  });

  test("WISE_BATCH, single ineligible creator: remainder line is singular", async ({ page }) => {
    await mockPayCycleList(page);
    await mockPayoutMethod(page, {
      method: "WISE",
      hasConnectedWise: true,
      hasActiveConnectFunding: false,
    }).install();
    await mockFundingPreview(page, [
      {
        route: "WISE_BATCH",
        wiseEligibleTotalCents: 45_000,
        eligibleCount: 4,
        ineligibleCount: 1,
        digest: "digest-v1",
        availableBalanceCents: 60_000,
        balanceState: "sufficient",
      },
    ]).install();

    await openCloseCycleModal(page);
    await expect(
      page
        .getByRole("dialog")
        .getByText("1 creator using other payout methods will remain for manual payout."),
    ).toBeVisible({ timeout: 5_000 });
  });

  test("WISE_BATCH with zero eligible creators offers only Close Cycle", async ({
    page,
  }) => {
    await mockPayCycleList(page);
    await mockPayoutMethod(page, {
      method: "WISE",
      hasConnectedWise: true,
      hasActiveConnectFunding: false,
    }).install();
    await mockFundingPreview(page, [
      {
        route: "WISE_BATCH",
        wiseEligibleTotalCents: 0,
        eligibleCount: 0,
        ineligibleCount: 4,
        digest: "digest-zero",
        availableBalanceCents: 60_000,
        balanceState: "sufficient",
      },
    ]).install();

    await openCloseCycleModal(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Close Cycle", exact: true })).toBeEnabled({
      timeout: 5_000,
    });
    await expect(dialog.getByText(/No creators are eligible for automatic payout/i)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close and Pay Cycle" })).toHaveCount(0);
  });

  test("CONNECT with zero debit offers only Close Cycle and no bank debit", async ({
    page,
  }) => {
    await mockPayCycleList(page);
    await mockPayoutMethod(page, {
      method: "STRIPE_CONNECT",
      hasConnectedWise: false,
      hasActiveConnectFunding: true,
    }).install();
    await mockFundingPreview(page, [
      { route: "CONNECT", breakdown: null, totalDebitCents: 0 },
    ]).install();

    await openCloseCycleModal(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Close Cycle", exact: true })).toBeEnabled({
      timeout: 5_000,
    });
    await expect(dialog.getByText("Total debited from your bank")).toHaveCount(0);
    await expect(dialog.getByText(/No creators are eligible for automatic payout/i)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close and Pay Cycle" })).toHaveCount(0);
  });

  test("CONNECT ready: 'Close and Pay Cycle' with the Stripe fee breakdown", async ({ page }) => {
    await mockPayCycleList(page);
    await mockPayoutMethod(page, {
      method: "STRIPE_CONNECT",
      hasConnectedWise: false,
      hasActiveConnectFunding: true,
    }).install();
    await mockFundingPreview(page, [
      {
        route: "CONNECT",
        breakdown: {
          creatorAmountCents: 40_000,
          achFeeCents: 500,
          payoutFeesCents: 300,
          crossBorderFeesCents: 0,
          fxEstimateCents: 0,
        },
        totalDebitCents: 40_800,
      },
    ]).install();

    await openCloseCycleModal(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Close and Pay Cycle" })).toBeEnabled({
      timeout: 5_000,
    });
    await expect(dialog.getByText(/debited from your bank via ACH/i)).toBeVisible();
    await expect(dialog.getByText("Total debited from your bank")).toBeVisible();
    await expect(dialog.getByText("$408.00")).toBeVisible();
  });

  test("LEGACY_MANUAL (rail unavailable): plain 'Close Cycle' + explicit no-auto-pay warning, never an auto-pay promise", async ({
    page,
  }) => {
    await mockPayCycleList(page);
    await mockPayoutMethod(page, {
      method: "WISE",
      hasConnectedWise: false, // Wise selected but not connected -> prerequisites lapsed
      hasActiveConnectFunding: false,
    }).install();
    await mockFundingPreview(page, [
      {
        route: "LEGACY_MANUAL",
        chosenMethod: "WISE",
        wiseEligibleTotalCents: 0,
        eligibleCount: 0,
        ineligibleCount: 5,
        digest: "digest-manual",
      },
    ]).install();

    await openCloseCycleModal(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Close Cycle", exact: true })).toBeVisible({
      timeout: 5_000,
    });
    await expect(dialog.getByText(/No creators will be paid now/i)).toBeVisible();
    await expect(dialog.getByText(/chosen payout method is currently unavailable/i)).toBeVisible();
    // Never the auto-pay body copy (Codex G4's exact false-promise regression).
    await expect(dialog.getByText(/paid automatically from your.*Wise balance/i)).toHaveCount(0);
  });
});

test.describe("Gate matrix (server-side launch gate -> fail-closed UI, spec §3.1)", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
  });

  test("gate OFF: a WISE-selected brand's close-confirm degrades to LEGACY_MANUAL copy (resolvePayoutRoute fails closed)", async ({
    page,
  }) => {
    // This is the OBSERVABLE effect of assertPayoutLaunchAllowed / launch-gate.ts
    // returning NOT_ALLOWLISTED for the WISE rail: resolvePayoutRoute (the
    // SAME function funding-preview calls) falls back to LEGACY_MANUAL. There
    // is no separate "gate off" banner in the close modal — the route itself
    // IS the fail-closed signal, and the assertion is that the UI never
    // promises an auto-pay it can't deliver.
    await mockPayCycleList(page);
    await mockPayoutMethod(page, {
      method: "WISE",
      hasConnectedWise: true, // connected, but the LAUNCH GATE (not connection status) blocks it
      hasActiveConnectFunding: false,
    }).install();
    await mockFundingPreview(page, [
      {
        route: "LEGACY_MANUAL",
        chosenMethod: "WISE",
        wiseEligibleTotalCents: 32_000,
        eligibleCount: 3,
        ineligibleCount: 0,
        digest: "digest-gate-off",
      },
    ]).install();

    await openCloseCycleModal(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Close Cycle", exact: true })).toBeVisible({
      timeout: 5_000,
    });
    await expect(dialog.getByText(/No creators will be paid now/i)).toBeVisible();
  });

});

// The former standalone rail selector is no longer mounted in the app.

test.describe("Duplicate-click and 409 drift (Codex G14)", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
    await mockPayCycleList(page);
    await mockPayoutMethod(page, {
      method: "WISE",
      hasConnectedWise: true,
      hasActiveConnectFunding: false,
    }).install();
  });

  test("two synchronous clicks on 'Close and Pay Cycle' — spec requires exactly one in-flight close request", async ({
    page,
  }) => {
    await mockFundingPreview(page, [
      {
        route: "WISE_BATCH",
        wiseEligibleTotalCents: 45_000,
        eligibleCount: 3,
        ineligibleCount: 0,
        digest: "digest-dup-click",
        availableBalanceCents: 60_000,
        balanceState: "sufficient",
      },
    ]).install();
    const close = mockClose(page, [{ status: 200, json: { closed: true } }], 250);
    await close.install();

    await openCloseCycleModal(page);
    const confirmBtn = page.getByRole("dialog").getByRole("button", { name: "Close and Pay Cycle" });
    await expect(confirmBtn).toBeEnabled({ timeout: 5_000 });

    // Two NATIVE click() calls dispatched in the SAME browser-side task, before
    // React can flush a re-render and commit the `disabled` DOM attribute
    // between them — the deterministic way to test true re-entrancy (a real
    // two-separate-clicks test only proves the `disabled` prop works, which
    // is a *different*, weaker claim than "no double POST under a fast
    // double-click/double-tap"). Spec 4.1: "Duplicate-click: one in-flight
    // request; button disabled while pending."
    //
    // FINDING (not fixed here — zero app/lib changes in scope): traced
    // `confirmCloseAndPay` / `handleCloseCycle` in app/brand/payments/page.tsx
    // and found NO synchronous re-entrancy guard (no ref/flag checked at
    // entry) — only the `disabled` prop, which reflects state that hasn't
    // committed yet at the moment of a second synchronous click. This
    // assertion encodes the spec's stated invariant; if it fails, that is the
    // real gap surfacing, not a broken test.
    await confirmBtn.evaluate((el: HTMLElement) => {
      el.click();
      el.click();
    });

    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 10_000 });
    expect(close.callCount()).toBe(1);
  });

  test("409 ROUTE_DRIFT keeps the modal open, shows the drift toast, and forces a fresh preview fetch", async ({
    page,
  }) => {
    const previewMock = mockFundingPreview(page, [
      {
        route: "WISE_BATCH",
        wiseEligibleTotalCents: 45_000,
        eligibleCount: 3,
        ineligibleCount: 0,
        digest: "digest-before-drift",
        availableBalanceCents: 60_000,
        balanceState: "sufficient",
      },
      {
        route: "WISE_BATCH",
        wiseEligibleTotalCents: 60_000,
        eligibleCount: 4,
        ineligibleCount: 0,
        digest: "digest-after-drift",
        availableBalanceCents: 60_000,
        balanceState: "sufficient",
      },
    ]);
    await previewMock.install();
    const close = mockClose(page, [
      { status: 409, json: { error: "drift", code: "ROUTE_DRIFT" } },
      { status: 200, json: { closed: true } },
    ]);
    await close.install();

    await openCloseCycleModal(page);
    expect(previewMock.callCount()).toBe(1);

    const confirmBtn = page.getByRole("dialog").getByRole("button", { name: "Close and Pay Cycle" });
    await expect(confirmBtn).toBeEnabled({ timeout: 5_000 });
    await confirmBtn.click();

    // Toast text is the ROUTE_DRIFT-specific copy (handleCloseCycle's `code` switch).
    await expect(page.getByRole("dialog").getByText("How this cycle pays out changed — review and confirm again.")).toBeVisible({
      timeout: 5_000,
    });
    // Modal stays open (a 409 never closes it) and the preview was re-fetched.
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect
      .poll(() => previewMock.callCount(), { timeout: 5_000 })
      .toBe(2);

    // A second confirm against the fresh numbers succeeds and closes the modal.
    await confirmBtn.click();
    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 10_000 });
    expect(close.callCount()).toBe(2);
  });
});

test.describe("Payment Integrations server gate", () => {
  test("Wise/PayPal connect card never shows 'Coming soon', whatever the server-resolved gate says", async ({
    page,
  }) => {
    await loginAsBrand(page);
    let integrationsCalled = false;
    await page.route("**/api/brand/integrations", async (route: Route) => {
      integrationsCalled = true;
      await route.fulfill({
        json: {
          paypal: null,
          wise: null,
          gate: {
            brandId: "any",
            allowlisted: true,
            wiseAllowed: true,
            manualWiseAllowed: true,
            connectAllowed: true,
            paypalAllowed: false,
          },
        },
      });
    });

    await page.goto("/brand/payments");
    await expect(page.getByRole("heading", { name: "Payment Integrations" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("Coming soon")).toHaveCount(0);
    // The mounted card must consume the gate and expose the permitted action.
    expect(integrationsCalled).toBe(true);
    await expect(page.getByRole("button", { name: /Connect Wise/i })).toBeVisible();
  });
});

// Actual connection, dispatch recovery and notification navigation.

test('Connect Wise requires explicit profile selection through actual local API and storage', async ({ page }) => {
  const brand = await withPrisma(async prisma => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: BRAND_EMAIL }, select: { id: true } });
    expect(await prisma.paymentIntegration.count({ where: { brandId: user.id, provider: 'WISE' } }), 'Fixture must not overwrite an existing integration').toBe(0);
    return user;
  });
  const stub = process.env.QA_STUB_BASE!;
  expect(stub).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
  const knob = async (status: number, profiles: unknown[]) => {
    const response = await fetch(`${stub}/qa/knobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ wise: { status, profiles } }) });
    expect(response.ok).toBe(true);
  };
  await knob(200, [{ id: 201, type: 'BUSINESS', details: { name: 'Local profile A' } }, { id: 202, type: 'BUSINESS', details: { name: 'Local profile B' } }]);
  try {
    await loginAsBrand(page);
    const initial = await page.request.get('/api/brand/integrations');
    expect(initial.ok()).toBe(true);
    expect((await initial.json()).gate?.wiseAllowed).toBe(true);
    await page.goto('/brand/payments');
    await page.getByRole('button', { name: 'Connect Wise', exact: true }).click();
    const modal = page.getByRole('dialog');
    await modal.getByLabel('API Token', { exact: true }).fill('qa-wise-profile-token');
    const [selection] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/brand/integrations/wise') && response.request().method() === 'POST'),
      modal.getByRole('button', { name: 'Test & Connect', exact: true }).click(),
    ]);
    expect(selection.status()).toBe(409);
    expect((await selection.json()).needsProfileSelection).toBe(true);
    await expect(modal.getByRole('radiogroup', { name: 'Wise business profile' })).toBeVisible();
    expect(await withPrisma(prisma => prisma.paymentIntegration.count({ where: { brandId: brand.id, provider: 'WISE' } }))).toBe(0);
    await modal.getByRole('radio', { name: /Local profile B/ }).check();
    const [saved] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/brand/integrations/wise') && response.request().method() === 'POST'),
      modal.getByRole('button', { name: 'Use this profile' }).click(),
    ]);
    expect(saved.status()).toBe(200);
    await expect(modal).toBeHidden();
    await expect(page.getByText('Local profile B').first()).toBeVisible();
    const row = await withPrisma(prisma => prisma.paymentIntegration.findUniqueOrThrow({
      where: { brandId_provider: { brandId: brand.id, provider: 'WISE' } }, select: { status: true, wiseProfileId: true, wiseProfileType: true },
    }));
    expect(row).toEqual({ status: 'CONNECTED', wiseProfileId: 202, wiseProfileType: 'BUSINESS' });
  } finally {
    await knob(403, []);
    await withPrisma(prisma => prisma.paymentIntegration.deleteMany({ where: { brandId: brand.id, provider: 'WISE' } }));
  }
});

test(
  "WISE_BATCH insufficient balance blocks close and offers refresh",
  async ({ page }) => {
    await loginAsBrand(page);
    await page.route("**/api/brand/pay-cycles", async (route: Route) => {
      if (route.request().method() !== "GET") return route.continue();
      await route.fulfill({
        json: [
          {
            id: "cyc_balance_gate",
            campaignId: "camp_balance_gate",
            frequency: "MONTHLY",
            periodStart: new Date(Date.now() - 20 * 86_400_000).toISOString(),
            periodEnd: new Date(Date.now() + 10 * 86_400_000).toISOString(),
            status: "OPEN",
            totalAmount: 500,
            totalOwed: 500,
            closedAt: null,
            campaign: { name: "Balance Gate Campaign", color: "#2563eb" },
            entries: [],
            latestViewSnapshot: null,
          },
        ],
      });
    });
    await page.route("**/api/brand/payout-method", async (route: Route) => {
      if (route.request().method() !== "GET") return route.continue();
      await route.fulfill({
        json: {
          method: "WISE",
          hasConnectedWise: true,
          hasActiveConnectFunding: false,
          stripeConnectEnabled: true,
          wisePayoutsEnabled: true,
        },
      });
    });
    await page.route("**/api/brand/pay-cycles/*/funding-preview", async (route: Route) => {
      await route.fulfill({
        json: {
          route: "WISE_BATCH",
          wiseEligibleTotalCents: 50_000,
          eligibleCount: 3,
          ineligibleCount: 0,
          digest: "digest-insufficient",
          availableBalanceCents: 12_000,
          balanceState: "insufficient",
        },
      });
    });

    await page.goto("/brand/payments");
    await page.getByText("Live accrued owed").click();
    await page
      .getByRole("button", { name: /^Close( and Pay)? Cycle$/ })
      .first()
      .click();

    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("button", { name: "Close and Pay Cycle" }),
    ).toBeDisabled({ timeout: 5_000 });
    await expect(
      dialog.getByText(/Wise balance is insufficient.*\$120\.00 available.*\$500\.00 required/i),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Refresh preview" })).toBeVisible();
  },
);

test('a committed close shows pending dispatch and cannot be reopened by an old list', async ({ page }) => {
  await loginAsBrand(page);
  // Deliberately keep returning OPEN after the close acknowledgement.
  await mockPayCycleList(page);
  await mockPayoutMethod(page, { method: 'WISE', hasConnectedWise: true, hasActiveConnectFunding: false }).install();
  await mockFundingPreview(page, [{ route: 'WISE_BATCH', wiseEligibleTotalCents: 45000,
    eligibleCount: 3, ineligibleCount: 0, digest: 'pending-close', availableBalanceCents: 60000, balanceState: 'sufficient' }]).install();
  let closeCalls = 0;
  await page.route('**/api/brand/pay-cycles/*/close', async route => {
    closeCalls += 1;
    await route.fulfill({ json: { closed: true, dispatchPending: true } });
  });
  await openCloseCycleModal(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Close and Pay Cycle' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText('Payout dispatch pending', { exact: true })).toBeVisible();
  await expect(page.getByText(/Payout dispatch has not completed; payment is not confirmed yet/)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Close( and Pay)? Cycle$/ })).toHaveCount(0);
  expect(closeCalls).toBe(1);
});

for (const lostAcknowledgement of [false, true]) {
  test(`closed Wise cycle retry ${lostAcknowledgement ? 'requires refresh after an unknown response' : 'queues once without claiming payment'}`, async ({ page }) => {
    await loginAsBrand(page);
    let reads = 0;
    await page.route('**/api/brand/pay-cycles', async route => {
      reads += 1;
      await route.fulfill({ json: [{ ...mockOpenCycle(), status: 'CLOSED', closedAt: daysAgoIso(1),
        payoutRoute: 'WISE_BATCH', dispatchPending: false, canRetryWiseBatch: true }] });
    });
    let calls = 0;
    await page.route('**/api/brand/pay-cycles/*/retry-wise-batch', async route => {
      calls += 1;
      if (lostAcknowledgement && calls === 1) return route.abort('failed');
      await new Promise(resolve => setTimeout(resolve, 150));
      await route.fulfill({ json: { ok: true, payCycleId: CYCLE_ID, jobId: 'local-queued-retry' } });
    });
    await page.goto('/brand/payments');
    const retry = page.getByRole('button', { name: 'Retry Wise payouts', exact: true });
    await expect(retry).toBeVisible();
    await retry.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    if (lostAcknowledgement) {
      await expect(page.getByText('Wise retry status unknown', { exact: true })).toBeVisible();
      await expect(retry).toHaveCount(0);
      expect(calls).toBe(1);
      const readsBefore = reads;
      await page.getByRole('button', { name: 'Refresh payout status' }).click();
      await expect(retry).toBeVisible();
      expect(reads).toBeGreaterThan(readsBefore);
      expect(calls).toBe(1);
      await retry.click();
    }
    await expect(page.getByText('Wise retry queued', { exact: true })).toBeVisible();
    await expect(page.getByText(/Payments are not confirmed yet; check each creator/)).toBeVisible();
    await expect(retry).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Close( and Pay)? Cycle$/ })).toHaveCount(0);
    expect(calls).toBe(lostAcknowledgement ? 2 : 1);
  });
}

test('a saved Wise failure notification opens the current payments page and persists read state', async ({ page }) => {
  await loginAsBrand(page);
  // Seed only the notification boundary. No payout or provider request is
  // generated; the real inbox GET, read PATCH and mounted navigation run.
  const notification = await withPrisma(async prisma => {
    const brand = await prisma.user.findUniqueOrThrow({ where: { email: BRAND_EMAIL }, select: { id: true } });
    return prisma.notification.create({ data: {
      userId: brand.id, type: 'PAYMENT_FAILED',
      title: 'Wise payout needs attention — local browser fixture',
      body: 'Review this synthetic payout notification.', linkUrl: '/brand/payments',
    }, select: { id: true, userId: true, title: true } });
  });
  try {
    await page.goto('/brand/dashboard');
    await page.getByRole('button', { name: 'Notifications', exact: true }).click();
    await page.getByText(notification.title, { exact: true }).click();
    await expect(page).toHaveURL(/\/brand\/payments$/);
    await expect(page.getByRole('heading', { name: 'Creator payments', exact: true })).toBeVisible();
    expect(await withPrisma(prisma => prisma.notification.findUniqueOrThrow({
      where: { id: notification.id }, select: { read: true },
    }))).toEqual({ read: true });
  } finally {
    await withPrisma(prisma => prisma.notification.deleteMany({ where: {
      id: notification.id, userId: notification.userId,
    } }));
  }
});
