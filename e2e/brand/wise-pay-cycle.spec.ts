/**
 * e2e/brand/wise-pay-cycle.spec.ts — WISE-DESIGN-SPEC.md §7.9 browser E2E.
 *
 * Gated behind WISE_E2E=1 (per the design spec's staged rollout) — without
 * the flag this whole file self-skips LOUDLY via `test.skip(..., reason)` at
 * file scope, never silently. Set WISE_E2E=1 to run it.
 *
 * ─── What this file actually drives, and why (read before editing) ──────────
 *
 * The design spec's fixture ask ("a fake Wise HTTP server that tests point
 * WISE base URLs at") assumes an env-var seam that does not exist in wave-1:
 * `lib/payout/wise-client.ts` / `wise-payouts.ts` hardcode
 * `https://api.sandbox.transferwise.tech` / `https://api.wise.com`;
 * `lib/payout/wise-webhook.ts` hardcodes
 * `https://wise.com/public-keys/notifications/{live,sandbox}`. None reads an
 * override. `../fixtures/wise-fake-server.ts` + `../fixtures/wise-fetch-intercept.cjs`
 * still deliver that fixture for real (a process-level fetch redirect loaded
 * via `--require`, documented in that file's header) — but wiring it into a
 * live dev-server run is out of scope for THIS executor brief (files under
 * e2e/ + e2e fixtures ONLY, zero app/lib changes), and isn't needed for the
 * journeys below anyway.
 *
 * Every journey here is instead driven the SAME way `e2e/brand/paypal-oauth.spec.ts`
 * already drives server state in this repo: `page.route()` interception of
 * this app's OWN API routes (funding-preview / close / payout-method). That's
 * sufficient because every journey in scope only needs the RESOLVED state a
 * real Wise call would have produced (a route decision, a balance
 * observation, an eligible-set digest) — never a live Wise round-trip itself.
 * `e2e/wise-fake-server.spec.ts` self-tests the deeper fixture directly (no
 * browser, no app) and genuinely runs today.
 *
 * ─── wave-1 vs wave-2 (only spec what wave-1 code supports) ──────────────────
 *
 * Traced against 442fc3d1 (feat/wise-live-payouts tip) before writing a
 * single test:
 *
 *  SUPPORTED (active tests below):
 *   - close-cycle-label contract (`closeCycleButtonLabel` /
 *     `app/brand/payments/page.tsx`'s close-confirm modal): route-driven
 *     "Close and Pay Cycle" vs "Close Cycle" per route, body copy per route,
 *     the LEGACY_MANUAL no-auto-pay warning.
 *   - WISE_BATCH mixed-eligibility rendering (wiseSplit: eligible total +
 *     `manualPayoutRemainderLine`).
 *
 *  SUPPORTED, but pinning a DISCOVERED GAP rather than the spec's intended
 *  behavior (active tests, loudly commented — not fixme, because the button
 *  IS reachable and DOES render something; it's just the wrong something):
 *   - Zero-eligible / zero-debit collapse to plain "Close Cycle" (spec §4.1
 *     row 5): `routeAutoPays(route)` — what `page.tsx` actually keys the
 *     label on — is PURELY route-type-based (`route === "CONNECT" || route
 *     === "WISE_BATCH"`) and never looks at `eligibleCount`/`totalDebitCents`.
 *     A zero-eligible WISE_BATCH or zero-debit CONNECT preview still shows
 *     "Close and Pay Cycle", enabled. `resolveCloseCycleState` (same file)
 *     DOES special-case this correctly and is unit-tested — it's just not
 *     called from the modal. Same root cause as the balance-state gap below.
 *   - Rail selection (`GET`/`PATCH /api/brand/payout-method`) — genuinely
 *     interactive once a brand has `hasConnectedWise`/`hasActiveConnectFunding`.
 *   - Gate-off degrade: `resolvePayoutRoute` (spec 3.1) folding a gated-off
 *     WISE brand to LEGACY_MANUAL is observable through funding-preview's
 *     `route` field and the PATCH 403 `NOT_ALLOWLISTED` reason.
 *   - Duplicate-click and 409-drift-forces-re-preview (Codex G14).
 *
 *  NOT SUPPORTED YET (test.fixme, each citing the exact gap found):
 *   - Connect flow incl. profile-selection 409 step: blocked, not by API
 *     readiness (POST /api/brand/integrations/wise + `wiseResolveProfileSelection`
 *     are wired and correct), but because
 *     `components/brand/PaymentIntegrationsCard.tsx` STILL hardcodes
 *     `PAYOUT_INTEGRATIONS_ENABLED = false` (client-only) and never fetches or
 *     reads the server-resolved gate `GET /api/brand/integrations` already
 *     returns. The card unconditionally renders its inert "Coming soon" state
 *     — "Connect Wise" is not clickable in a real browser at this SHA. This is
 *     implementation-order phase G ("Connection UI + profile selection",
 *     WISE-DESIGN-SPEC.md §9) — not landed. See the confirmatory (non-fixme)
 *     test below that locks today's actual inert-card behavior.
 *     [STALE as of 2026-08-08 — `PAYOUT_INTEGRATIONS_ENABLED` no longer
 *     exists, the card reads the server gate, and no "Coming soon" state
 *     remains anywhere (__tests__/design/no-coming-soon.test.ts). This whole
 *     header + the fixme list below need a dedicated re-baseline pass; the
 *     2026-08-08 lane only inverted the string assertions.]
 *   - WISE_BATCH balance-state gating (spec §4.1, row 4 — insufficient/unknown
 *     disables "Close and Pay Cycle" + shows top-up copy + a "Refresh
 *     preview" action): `funding-preview` already returns `balanceState` /
 *     `availableBalanceCents` (gap G3, a9d8a8c0) and
 *     `lib/brand/close-cycle-label.ts`'s `resolveCloseCycleState` already
 *     encodes the correct disabled behavior and is unit-tested — but
 *     `app/brand/payments/page.tsx` never reads either field from the
 *     response and never calls `resolveCloseCycleState`
 *     (`grep -n "balanceState" app/brand/payments/page.tsx` — zero matches).
 *     The modal enables "Close and Pay Cycle" for ANY WISE_BATCH route with
 *     `eligibleCount > 0`, regardless of balance, today.
 *   - Outbox dispatch-pending, retry UI, audit view: implementation-order
 *     phases D/I (WISE-DESIGN-SPEC.md §9) — not landed at all yet (no
 *     `{closed, dispatchPending}` contract, no Retry button, no
 *     `/brand/payments/[paymentId]` route).
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { loginAsBrand } from "../helpers/auth";
import {
  FakeWiseServer,
  businessProfile,
} from "../fixtures/wise-fake-server";

/**
 * Fixed (not random) port for the fixme-only connect journey below, so a
 * separately-started dev server (`NODE_OPTIONS="--require .../wise-fetch-intercept.cjs"
 * E2E_FAKE_WISE_PORT=41999 npm run dev`) and this test process agree on where
 * the fake Wise server lives without any runtime coordination channel between
 * the two OS processes. Matches the example in wise-fetch-intercept.cjs's header.
 */
const FIXED_FAKE_WISE_PORT = 41_999;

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
    await expect(dialog.getByText(/make sure it covers/i)).toBeVisible();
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

  test("WISE_BATCH, zero eligible: WAVE-1 GAP — still shows 'Close and Pay Cycle' (spec says it should collapse to plain 'Close Cycle')", async ({
    page,
  }) => {
    // FINDING: spec §4.1 row 5 requires WISE_BATCH/CONNECT with eligibleCount=0
    // or totalDebitCents=0 to collapse to plain "Close Cycle" (nothing WILL be
    // auto-paid, so the button must not promise it). lib/brand/close-cycle-label.ts's
    // `resolveCloseCycleState` encodes exactly that (`zeroEligible` branch) and is
    // unit-tested — but app/brand/payments/page.tsx does NOT call it. It derives
    // the button label from `routeAutoPays(resolvedRoute)` instead
    // (`modalWillAutoPay = resolvedRoute ? routeAutoPays(resolvedRoute) : listWillAutoPay`),
    // and `routeAutoPays` is PURELY route-type-based:
    //   `return route === "CONNECT" || route === "WISE_BATCH";`
    // — it never looks at eligibleCount/totalDebitCents. So a WISE_BATCH preview
    // with ZERO eligible creators still renders "Close and Pay Cycle", ENABLED,
    // even though closing pays nobody automatically. This assertion pins that
    // ACTUAL (gap) behavior; when someone wires resolveCloseCycleState into the
    // modal, this test needs deliberately flipping to the spec-correct
    // "Close Cycle" expectation, not silently going red.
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
    await expect(dialog.getByRole("button", { name: "Close and Pay Cycle" })).toBeEnabled({
      timeout: 5_000,
    });
  });

  test("CONNECT, zero-debit (no fundable creators): WAVE-1 GAP — same false-promise label, AND the fee breakdown silently never renders", async ({
    page,
  }) => {
    // Same root cause as the WISE_BATCH case above. Additionally, for CONNECT
    // specifically: the API returns `{ route: "CONNECT", breakdown: null,
    // totalDebitCents: 0 }` for a no-fundable-creators close (funding-preview
    // route.ts's explicit fallback), and page.tsx only calls `setFundingPreview`
    // `if (body.route === "CONNECT" && body.breakdown)` — so `fundingPreview`
    // stays `null` and the entire fee-breakdown block
    // (`resolvedRoute === "CONNECT" && fundingPreview !== null`) never renders.
    // The brand sees only the generic "pays $450.00 ... debited via ACH ...
    // paid automatically" line with an enabled "Close and Pay Cycle" button and
    // NO breakdown — a close that will not actually debit anything.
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
    await expect(dialog.getByRole("button", { name: "Close and Pay Cycle" })).toBeEnabled({
      timeout: 5_000,
    });
    await expect(dialog.getByText("Total debited from your bank")).toHaveCount(0);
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
    await expect(dialog.getByText(/no one is paid automatically/i)).toBeVisible();
    await expect(dialog.getByText(/Wise payouts are currently unavailable/i)).toBeVisible();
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
    await expect(dialog.getByText(/no one is paid automatically/i)).toBeVisible();
  });

  test("gate OFF: PATCH /api/brand/payout-method rejects WISE with 403 NOT_ALLOWLISTED, and the UI reverts the optimistic selection", async ({
    page,
  }) => {
    await mockPayCycleList(page);
    const payoutMethodMock = mockPayoutMethod(page, {
      method: "STRIPE_CONNECT",
      hasConnectedWise: true,
      hasActiveConnectFunding: true,
    });
    payoutMethodMock.setPatchResponder(() => ({
      status: 403,
      json: {
        error: "This brand is not enabled for WISE payouts.",
        reason: "NOT_ALLOWLISTED",
      },
    }));
    await payoutMethodMock.install();

    await page.goto("/brand/payments");
    await expect(page.getByRole("group", { name: "Payout method" })).toBeVisible({
      timeout: 15_000,
    });

    await page
      .getByRole("group", { name: "Payout method" })
      .getByRole("button", { name: "Wise (batch payout)", exact: true })
      .click();

    // Reverts the optimistic switch and surfaces the server's error text
    // (app/brand/payments/page.tsx `savePayoutMethod`'s !res.ok branch).
    await expect(
      page.getByText("This brand is not enabled for WISE payouts."),
    ).toBeVisible({ timeout: 5_000 });
    await expect(
      page
        .getByRole("group", { name: "Payout method" })
        .getByRole("button", { name: "Stripe (bank auto-debit)", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("Rail selection", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsBrand(page);
  });

  test("switching from Stripe to Wise (both ready) persists via PATCH and updates the selected pill", async ({
    page,
  }) => {
    await mockPayCycleList(page);
    const payoutMethodMock = mockPayoutMethod(page, {
      method: "STRIPE_CONNECT",
      hasConnectedWise: true,
      hasActiveConnectFunding: true,
    });
    await payoutMethodMock.install();

    await page.goto("/brand/payments");
    const group = page.getByRole("group", { name: "Payout method" });
    await expect(group).toBeVisible({ timeout: 15_000 });

    const wiseBtn = group.getByRole("button", { name: "Wise (batch payout)", exact: true });
    const stripeBtn = group.getByRole("button", {
      name: "Stripe (bank auto-debit)",
      exact: true,
    });
    await expect(stripeBtn).toHaveAttribute("aria-pressed", "true");
    await expect(wiseBtn).toHaveAttribute("aria-pressed", "false");
    // Ready (hasConnectedWise=true) and not yet selected -> clickable, no
    // "Coming soon" suffix (that only shows when NOT ready and NOT selected).
    await expect(wiseBtn).toBeEnabled();
    await expect(wiseBtn).not.toContainText("Coming soon");

    await wiseBtn.click();

    await expect(wiseBtn).toHaveAttribute("aria-pressed", "true");
    await expect(stripeBtn).toHaveAttribute("aria-pressed", "false");
    expect(payoutMethodMock.patchCalls).toEqual([{ method: "WISE" }]);
  });

  // INVERTED 2026-08-08 (owner: "in v2 remove commign soon from everything").
  // PayoutMethodSelector has had NO coming-soon state since the connect-first
  // rework — an unconnected brand gets an ACTIONABLE "· Connect Wise first"
  // chip, never a greyed dead end. components/brand/__tests__/
  // PayoutMethodSelector.test.tsx owns that ("never renders 'Coming soon' in
  // any state") and __tests__/design/no-coming-soon.test.ts now bans the
  // string tree-wide. Kept (not deleted) so the string can never be re-added
  // silently. NOTE: the rest of this test is stale for an unrelated reason —
  // the "Payout method" card was REMOVED from /brand/payments (owner
  // 2026-07-22, app/brand/payments/page.tsx:57), so the `group` lookup above
  // cannot resolve. This spec is not run by the unit gate and needs its own
  // pass; that is out of this lane's scope.
  test("Wise pill is never 'Coming soon' — unconnected + unselected is actionable, not a dead end", async ({
    page,
  }) => {
    await mockPayCycleList(page);
    await mockPayoutMethod(page, {
      method: "STRIPE_CONNECT",
      hasConnectedWise: false,
      hasActiveConnectFunding: true,
    }).install();

    await page.goto("/brand/payments");
    const group = page.getByRole("group", { name: "Payout method" });
    await expect(group).toBeVisible({ timeout: 15_000 });

    const wiseBtn = group.getByRole("button", { name: /Wise \(batch payout\)/ });
    await expect(wiseBtn).not.toContainText("Coming soon");
  });
});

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
    await expect(page.getByText("How this cycle pays out changed — review and confirm again.")).toBeVisible({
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

// ─── Confirmatory (non-fixme) test locking today's actual inert-card behavior ─
//
// Not part of the spec's journey list — added so the day someone wires
// PaymentIntegrationsCard to the server gate, THIS test breaks first and
// points straight at activating the `test.fixme` connect journey below.

test.describe("Payment Integrations card — current wave-1 state", () => {
  // INVERTED 2026-08-08 (owner: "in v2 remove commign soon from everything").
  // This test locked the OLD inert card, which rendered "Coming soon" while
  // `PAYOUT_INTEGRATIONS_ENABLED` was hardcoded false. That constant is gone —
  // PaymentIntegrationsCard now consumes the server-resolved gate and, when
  // the gate is off, explains WHY instead of showing a pre-launch pill
  // (components/brand/__tests__/PaymentIntegrationsCard.test.tsx: "gate OFF:
  // explanatory copy, no 'Coming soon' string"). Kept as an absence assertion
  // rather than deleted. The `integrationsCalled === false` leg below is also
  // stale (the card DOES fetch the gate now); this spec is not run by the unit
  // gate and needs its own pass — out of this lane's scope.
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
    // Even a fully-allowlisted gate response must not matter — the card never
    // even fetches it while PAYOUT_INTEGRATIONS_ENABLED is hardcoded false.
    expect(integrationsCalled).toBe(false);
  });
});

// ─── wave-2 / not-yet-wired journeys ────────────────────────────────────────
//
// `test.fixme(title, body)` — NOT `test.fixme(condition, description)` (that
// overload annotates tests declared AFTER it in the same scope; called bare
// at module scope with nothing following it, it would silently do nothing).
// `test.fixme(title, body)` declares a real, independently-listed test entry
// that Playwright SKIPS by default — exactly what "activate later" needs:
// visible in `playwright test --list`, not executed, with a real body ready
// to go once the gap it cites is closed (just delete `.fixme`).

test.fixme(
  "Connect Wise: a multi-BUSINESS token forces the explicit profile-selection 409 step (spec §4.2, §7.9; phase G, §9)",
  async ({ page }) => {
    // GAP THIS IS BLOCKED ON: components/brand/PaymentIntegrationsCard.tsx
    // hardcodes `PAYOUT_INTEGRATIONS_ENABLED = false` (client-only) and never
    // fetches/reads the server-resolved gate GET /api/brand/integrations
    // already returns — the card unconditionally renders its inert "Coming
    // soon" state (see the confirmatory, non-fixme test above), so there is
    // no "Connect Wise" button to click yet. The SERVER side is already
    // correct: POST /api/brand/integrations/wise + wiseResolveProfileSelection
    // (lib/payout/wise-client.ts) return 409 { needsProfileSelection: true,
    // profiles } for a multi-BUSINESS token and persist nothing until an
    // explicit re-POST with wiseProfileId.
    //
    // Deliberately NOT mocked via page.route() here — the whole point of this
    // journey is proving the REAL profile-resolution round-trip, so it uses
    // the actual fake Wise HTTP server + the process-level fetch redirect
    // (wise-fetch-intercept.cjs). That means the Next.js dev server THIS test
    // runs against must have been started with:
    //   E2E_FAKE_WISE_PORT=41999 NODE_OPTIONS="--require $(pwd)/e2e/fixtures/wise-fetch-intercept.cjs" npm run dev
    // — a prerequisite this test cannot arrange for itself (a Playwright test
    // process and the app's dev server are separate OS processes; see
    // wise-fetch-intercept.cjs's header for why).
    const wise = new FakeWiseServer();
    await wise.listen(FIXED_FAKE_WISE_PORT);
    try {
      const token = "multi-biz-token-e2e";
      wise.setProfiles(token, [
        businessProfile(201, "Acme Creators LLC"),
        businessProfile(202, "Acme Studio Inc"),
      ]);

      await loginAsBrand(page);
      await page.goto("/brand/payments");
      // Same row-scoping convention as e2e/brand/payment-integrations.spec.ts's
      // PayPal-row lookup, applied to the Wise row.
      const wiseRow = page
        .locator('div:has(> div:has-text("Wise"))')
        .filter({ hasText: "Not connected" })
        .first();
      await wiseRow.getByRole("button", { name: /connect/i }).click();

      await page.getByLabel(/API Token/i).fill(token);
      await page.getByRole("button", { name: "Test & Connect" }).click();

      // The 409 needsProfileSelection step: both business profiles listed,
      // no silent auto-pick (G13's whole point).
      await expect(page.getByText("Acme Creators LLC")).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText("Acme Studio Inc")).toBeVisible();

      await page.getByText("Acme Creators LLC").click();
      await page.getByRole("button", { name: /Confirm|Use this profile/i }).click();

      await expect(page.getByText("Connected")).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText("Acme Creators LLC")).toBeVisible();
    } finally {
      await wise.close();
    }
  },
);

test.fixme(
  "WISE_BATCH balance-state gating: insufficient/unknown disables 'Close and Pay Cycle' + shows top-up copy + 'Refresh preview' (spec §4.1 row 4)",
  async ({ page }) => {
    // GAP THIS IS BLOCKED ON: funding-preview already returns balanceState /
    // availableBalanceCents (gap G3, a9d8a8c0) and
    // lib/brand/close-cycle-label.ts's resolveCloseCycleState already encodes
    // the disabled-on-insufficient/unknown behavior correctly (and is
    // unit-tested) — but app/brand/payments/page.tsx never reads either field
    // from the response and never calls resolveCloseCycleState. See the
    // active (non-fixme) "WISE_BATCH, sufficient balance" test above, which
    // pins that the button stays enabled today regardless of balanceState.
    //
    // This body uses the SAME page.route() technique as the active tests
    // (no real Wise call needed — balanceState is purely a funding-preview
    // response field) and asserts the spec's §4.1 row 4 copy contract
    // verbatim: "Wise balance is insufficient/unknown ($Z available, $X
    // required). Top up Wise and refresh." + a disabled button + a "Refresh
    // preview" action that re-fetches (mirrors the existing previewError
    // "Retry preview" affordance's wiring).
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

test.fixme(
  "Outbox dispatch-pending recovery UI after close (spec §3.2, §4.3, §5, §7.9; phase D, §9)",
  async () => {
    // GAP THIS IS BLOCKED ON: the {closed, dispatchPending} API contract, the
    // PayoutDispatch outbox table, and any UI surfacing "dispatch-pending" do
    // not exist yet — the close route returns a plain success/failure today
    // (verified: `grep -rn "dispatchPending" app/ lib/` — zero matches
    // outside WISE-DESIGN-SPEC.md itself). Deliberately left as a title-only
    // placeholder (this body never runs under default fixme semantics)
    // rather than guessing at UI copy/selectors that don't exist anywhere
    // yet — write the real assertions when phase D lands.
  },
);

test.fixme(
  "Retry Wise payout button on a closed cycle (spec §4.3, §7.9; phase I, §9)",
  async () => {
    // GAP THIS IS BLOCKED ON: retry-wise-batch (app/api/brand/pay-cycles/[id]/
    // retry-wise-batch) is a correctly-gated API with NO UI caller today
    // (spec §1a, verbatim: "It has no UI caller today.") — no button exists
    // to click. Placeholder for the same reason as the outbox test above.
  },
);

test.fixme(
  "Payment/cycle audit view + repaired recovery deep links (spec §4.3, §7.9; phase I, §9)",
  async () => {
    // GAP THIS IS BLOCKED ON: /brand/payments/[paymentId] does not exist yet
    // (spec §1b, G7, verbatim: "the route doesn't exist") — nothing to
    // navigate to or assert on. Placeholder for the same reason as above.
  },
);
