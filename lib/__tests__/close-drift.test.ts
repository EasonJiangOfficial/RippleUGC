/**
 * Codex G14 + fix-round H (F1/F2) — unit tests for the PURE assertCloseMatchesPreview
 * drift matrix (lib/pay-cycle-service). The function no longer reads the DB: the caller
 * passes `currentAutoDebitCents` (the debit that WILL fire, computed from entries
 * recomputed under the boundary lock inside the close tx). These tests drive that value
 * directly. Every other pay-cycle-service dependency is the real module.
 */
import { describe, expect, it } from "vitest";

import {
  assertCloseMatchesPreview,
  PayCycleCloseError,
  connectDebitDriftToleranceCents,
  type PayoutRoute,
} from "@/lib/pay-cycle-service";

function expectCode(fn: () => void, code: string): PayCycleCloseError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(PayCycleCloseError);
    expect((err as PayCycleCloseError).code).toBe(code);
    return err as PayCycleCloseError;
  }
  throw new Error(`expected a ${code} PayCycleCloseError but none was thrown`);
}

describe("assertCloseMatchesPreview — G14/H drift matrix (pure)", () => {
  const run = (
    route: PayoutRoute,
    expectation: unknown,
    currentAutoDebitCents: number | null,
  ) =>
    assertCloseMatchesPreview(
      route,
      expectation as never,
      currentAutoDebitCents,
    );

  // ── LEGACY_MANUAL (no debit) ──
  it("LEGACY_MANUAL with NO echo resolves (a bare close is safe — no debit)", () => {
    expect(() => run("LEGACY_MANUAL", undefined, null)).not.toThrow();
  });

  it("LEGACY_MANUAL with an echo of CONNECT (route flipped OFF mid-modal) → ROUTE_DRIFT", () => {
    expectCode(
      () =>
        run(
          "LEGACY_MANUAL",
          { expectedRoute: "CONNECT", expectedTotalDebitCents: 10_131 },
          null,
        ),
      "ROUTE_DRIFT",
    );
  });

  // ── WISE_BATCH (no ACH debit; bind is "does money move" + route echo) ──
  it("WISE_BATCH, money WILL move, NO echo → PREVIEW_REQUIRED (F1)", () => {
    expectCode(() => run("WISE_BATCH", undefined, 5_000), "PREVIEW_REQUIRED");
  });

  it("WISE_BATCH, NOBODY Wise-eligible (0), NO echo resolves (no money moves)", () => {
    expect(() => run("WISE_BATCH", undefined, 0)).not.toThrow();
  });

  it("I-2: WISE_BATCH, money moves, route echo but NO amount → PREVIEW_REQUIRED (the amount must be bound now, not just the route)", () => {
    expectCode(
      () => run("WISE_BATCH", { expectedRoute: "WISE_BATCH" }, 5_000),
      "PREVIEW_REQUIRED",
    );
  });

  it("I-2: WISE_BATCH with a matching route + EXACT amount echo resolves", () => {
    expect(() =>
      run(
        "WISE_BATCH",
        { expectedRoute: "WISE_BATCH", expectedTotalDebitCents: 5_000 },
        5_000,
      ),
    ).not.toThrow();
  });

  it("I-2: WISE_BATCH with an amount echo WITHIN the 1% tolerance resolves", () => {
    // 5_000 → tolerance = max(2, floor(50)) = 50; 5_040 is within band.
    expect(() =>
      run(
        "WISE_BATCH",
        { expectedRoute: "WISE_BATCH", expectedTotalDebitCents: 5_040 },
        5_000,
      ),
    ).not.toThrow();
  });

  it("I-2: WISE_BATCH with an amount echo BEYOND tolerance → DEBIT_DRIFT (a creator switched to Wise between preview and close, inflating the batch)", () => {
    const err = expectCode(
      () =>
        run(
          "WISE_BATCH",
          { expectedRoute: "WISE_BATCH", expectedTotalDebitCents: 5_000 },
          14_000,
        ),
      "DEBIT_DRIFT",
    );
    // Carries the CURRENT (inflated) Wise total so the modal can re-confirm.
    expect(err.currentTotalDebitCents).toBe(14_000);
  });

  it("WISE_BATCH with a CONNECT echo → ROUTE_DRIFT", () => {
    expectCode(
      () =>
        run(
          "WISE_BATCH",
          { expectedRoute: "CONNECT", expectedTotalDebitCents: 5_000 },
          5_000,
        ),
      "ROUTE_DRIFT",
    );
  });

  // ── CONNECT (the debit-bearing route) ──
  it("CONNECT with no fundable creators (null) + no echo resolves (no debit to bind)", () => {
    expect(() => run("CONNECT", undefined, null)).not.toThrow();
  });

  it("CONNECT with a real debit but NO echo → PREVIEW_REQUIRED (carries the current debit)", () => {
    const err = expectCode(
      () => run("CONNECT", undefined, 10_131),
      "PREVIEW_REQUIRED",
    );
    expect(err.currentRoute).toBe("CONNECT");
    expect(err.currentTotalDebitCents).toBe(10_131);
  });

  it("CONNECT with an exact matching echo resolves", () => {
    expect(() =>
      run(
        "CONNECT",
        { expectedRoute: "CONNECT", expectedTotalDebitCents: 10_131 },
        10_131,
      ),
    ).not.toThrow();
  });

  it("CONNECT with an echo WITHIN tolerance resolves (absorbs sub-cent gross-up jitter)", () => {
    // tolerance = max(2, floor(10131 * 0.01)) = 101¢. 10131 vs 10130 → within.
    expect(connectDebitDriftToleranceCents(10_131)).toBe(101);
    expect(() =>
      run(
        "CONNECT",
        { expectedRoute: "CONNECT", expectedTotalDebitCents: 10_130 },
        10_131,
      ),
    ).not.toThrow();
  });

  it("CONNECT with an echo BEYOND tolerance → DEBIT_DRIFT (carries the current debit)", () => {
    const err = expectCode(
      () =>
        run(
          "CONNECT",
          { expectedRoute: "CONNECT", expectedTotalDebitCents: 5_000 },
          10_131,
        ),
      "DEBIT_DRIFT",
    );
    expect(err.currentTotalDebitCents).toBe(10_131);
  });

  it("CONNECT resolved but the echo said LEGACY_MANUAL (toggle flipped ON mid-modal) → ROUTE_DRIFT (the critical surprise-debit case)", () => {
    expectCode(
      () => run("CONNECT", { expectedRoute: "LEGACY_MANUAL" }, 10_131),
      "ROUTE_DRIFT",
    );
  });
});
