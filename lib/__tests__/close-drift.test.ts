/**
 * Codex G14 — unit tests for the REAL assertCloseMatchesPreview drift matrix
 * (lib/pay-cycle-service). previewCycleFundingBreakdown is mocked so we drive the
 * CONNECT debit exactly; every other pay-cycle-service dependency is the real module.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPreview = vi.fn();
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  previewCycleFundingBreakdown: (...args: unknown[]) => mockPreview(...args),
  prepareStripeConnectPayoutsForCycle: vi.fn(),
  CONNECT_PAYMENT_PROVIDER: "STRIPE_CONNECT",
}));

import {
  assertCloseMatchesPreview,
  PayCycleCloseError,
  connectDebitDriftToleranceCents,
  type PayoutRoute,
} from "@/lib/pay-cycle-service";

async function expectCode(
  p: Promise<unknown>,
  code: string,
): Promise<PayCycleCloseError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(PayCycleCloseError);
    expect((err as PayCycleCloseError).code).toBe(code);
    return err as PayCycleCloseError;
  }
  throw new Error(`expected a ${code} PayCycleCloseError but none was thrown`);
}

describe("assertCloseMatchesPreview — G14 drift matrix", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPreview.mockResolvedValue({ totalDebitCents: 10_131, breakdown: {} });
  });

  const run = (route: PayoutRoute, expectation?: unknown) =>
    assertCloseMatchesPreview("cycle-1", route, expectation as never);

  // ── LEGACY_MANUAL (no debit) ──
  it("LEGACY_MANUAL with NO echo resolves (a bare close is safe — no debit)", async () => {
    await expect(run("LEGACY_MANUAL", undefined)).resolves.toBeUndefined();
    expect(mockPreview).not.toHaveBeenCalled(); // no debit → no preview computed
  });

  it("LEGACY_MANUAL with an echo of CONNECT (route flipped OFF mid-modal) → ROUTE_DRIFT", async () => {
    await expectCode(
      run("LEGACY_MANUAL", { expectedRoute: "CONNECT", expectedTotalDebitCents: 10_131 }),
      "ROUTE_DRIFT",
    );
  });

  // ── WISE_BATCH (no ACH debit) ──
  it("WISE_BATCH with NO echo → PREVIEW_REQUIRED", async () => {
    await expectCode(run("WISE_BATCH", undefined), "PREVIEW_REQUIRED");
  });

  it("WISE_BATCH with a matching route echo resolves", async () => {
    await expect(
      run("WISE_BATCH", { expectedRoute: "WISE_BATCH" }),
    ).resolves.toBeUndefined();
  });

  it("WISE_BATCH with a CONNECT echo → ROUTE_DRIFT", async () => {
    await expectCode(run("WISE_BATCH", { expectedRoute: "CONNECT" }), "ROUTE_DRIFT");
  });

  // ── CONNECT (the debit-bearing route) ──
  it("CONNECT with no fundable creators (preview null) + no echo resolves (no debit to bind)", async () => {
    mockPreview.mockResolvedValue(null);
    await expect(run("CONNECT", undefined)).resolves.toBeUndefined();
  });

  it("CONNECT with a real debit but NO echo → PREVIEW_REQUIRED (carries the current debit)", async () => {
    const err = await expectCode(run("CONNECT", undefined), "PREVIEW_REQUIRED");
    expect(err.currentRoute).toBe("CONNECT");
    expect(err.currentTotalDebitCents).toBe(10_131);
  });

  it("CONNECT with an exact matching echo resolves", async () => {
    await expect(
      run("CONNECT", { expectedRoute: "CONNECT", expectedTotalDebitCents: 10_131 }),
    ).resolves.toBeUndefined();
  });

  it("CONNECT with an echo WITHIN tolerance resolves (absorbs sub-cent gross-up jitter)", async () => {
    // tolerance = max(2, floor(10131 * 0.01)) = 101¢. 10131 vs 10130 → within.
    expect(connectDebitDriftToleranceCents(10_131)).toBe(101);
    await expect(
      run("CONNECT", { expectedRoute: "CONNECT", expectedTotalDebitCents: 10_130 }),
    ).resolves.toBeUndefined();
  });

  it("CONNECT with an echo BEYOND tolerance → DEBIT_DRIFT (carries the current debit)", async () => {
    const err = await expectCode(
      run("CONNECT", { expectedRoute: "CONNECT", expectedTotalDebitCents: 5_000 }),
      "DEBIT_DRIFT",
    );
    expect(err.currentTotalDebitCents).toBe(10_131);
  });

  it("CONNECT resolved but the echo said LEGACY_MANUAL (toggle flipped ON mid-modal) → ROUTE_DRIFT (the critical surprise-debit case)", async () => {
    await expectCode(
      run("CONNECT", { expectedRoute: "LEGACY_MANUAL" }),
      "ROUTE_DRIFT",
    );
  });
});
