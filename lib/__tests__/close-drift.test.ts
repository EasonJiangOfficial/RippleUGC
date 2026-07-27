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
    currentWiseSetDigest?: string | null,
    // Phase D (G11): the CONNECT immutable-PLAN digest recomputed under the boundary lock.
    currentConnectPlanDigest?: string | null,
    // Per-creator rails: the WISE-lane eligible total recomputed under the boundary lock.
    currentWiseTotalCents?: number | null,
  ) =>
    assertCloseMatchesPreview(
      route,
      expectation as never,
      currentAutoDebitCents,
      currentWiseSetDigest,
      currentConnectPlanDigest,
      currentWiseTotalCents,
    );

  // K-3: fixed set digests — the pure function only compares equality.
  const SET_A = "sha256:set-A";
  const SET_B = "sha256:set-B";
  // Phase D (G11): fixed CONNECT plan digests (sorted creatorId:amountCents over fundables).
  const PLAN_A = "sha256:plan-A";
  const PLAN_B = "sha256:plan-B";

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

  // ── WISE_BATCH (K-3: EXACT cents + EXACT set digest, NO tolerance) ──
  it("WISE_BATCH, money WILL move, NO echo → PREVIEW_REQUIRED (F1)", () => {
    expectCode(() => run("WISE_BATCH", undefined, 5_000, SET_A), "PREVIEW_REQUIRED");
  });

  it("WISE_BATCH, NOBODY Wise-eligible (0), NO echo resolves (no money moves)", () => {
    expect(() => run("WISE_BATCH", undefined, 0, SET_A)).not.toThrow();
  });

  it("WISE_BATCH, money moves, route echo but NO amount → PREVIEW_REQUIRED", () => {
    expectCode(
      () => run("WISE_BATCH", { expectedRoute: "WISE_BATCH" }, 5_000, SET_A),
      "PREVIEW_REQUIRED",
    );
  });

  it("K-3: WISE_BATCH, money moves, route + amount but NO set digest → PREVIEW_REQUIRED", () => {
    expectCode(
      () =>
        run(
          "WISE_BATCH",
          { expectedRoute: "WISE_BATCH", expectedTotalDebitCents: 5_000 },
          5_000,
          SET_A,
        ),
      "PREVIEW_REQUIRED",
    );
  });

  it("K-3: WISE_BATCH with matching route + EXACT amount + EXACT set digest resolves", () => {
    expect(() =>
      run(
        "WISE_BATCH",
        {
          expectedRoute: "WISE_BATCH",
          expectedTotalDebitCents: 5_000,
          expectedWiseSetDigest: SET_A,
        },
        5_000,
        SET_A,
      ),
    ).not.toThrow();
  });

  it("K-3: WISE_BATCH with a +1¢ inflation → DEBIT_DRIFT (NO tolerance on the Wise rail)", () => {
    // Under the old 1% band 5_001 vs 5_000 passed; K-3 requires EXACT cents.
    const err = expectCode(
      () =>
        run(
          "WISE_BATCH",
          {
            expectedRoute: "WISE_BATCH",
            expectedTotalDebitCents: 5_000,
            expectedWiseSetDigest: SET_A,
          },
          5_001,
          SET_A,
        ),
      "DEBIT_DRIFT",
    );
    expect(err.currentTotalDebitCents).toBe(5_001);
  });

  it("K-3: WISE_BATCH equal-total creator SWAP (SAME cents, DIFFERENT set) → DEBIT_DRIFT", () => {
    // The amount is identical (5_000), so only the SET digest catches the swap.
    const err = expectCode(
      () =>
        run(
          "WISE_BATCH",
          {
            expectedRoute: "WISE_BATCH",
            expectedTotalDebitCents: 5_000,
            expectedWiseSetDigest: SET_A,
          },
          5_000,
          SET_B,
        ),
      "DEBIT_DRIFT",
    );
    expect(err.currentTotalDebitCents).toBe(5_000);
  });

  it("K-3: WISE_BATCH amount echo BEYOND any old band → DEBIT_DRIFT", () => {
    const err = expectCode(
      () =>
        run(
          "WISE_BATCH",
          {
            expectedRoute: "WISE_BATCH",
            expectedTotalDebitCents: 5_000,
            expectedWiseSetDigest: SET_A,
          },
          14_000,
          SET_A,
        ),
      "DEBIT_DRIFT",
    );
    expect(err.currentTotalDebitCents).toBe(14_000);
  });

  it("WISE_BATCH with a CONNECT echo → ROUTE_DRIFT (checked before the amount/digest binds)", () => {
    expectCode(
      () =>
        run(
          "WISE_BATCH",
          {
            expectedRoute: "CONNECT",
            expectedTotalDebitCents: 5_000,
            expectedWiseSetDigest: SET_A,
          },
          5_000,
          SET_A,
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

  it("CONNECT with an exact matching echo (route + debit + plan digest) resolves", () => {
    // Phase D (G11): a money-moving CONNECT close now ALSO binds the immutable plan digest.
    expect(() =>
      run(
        "CONNECT",
        {
          expectedRoute: "CONNECT",
          expectedTotalDebitCents: 10_131,
          expectedConnectPlanDigest: PLAN_A,
        },
        10_131,
        null,
        PLAN_A,
      ),
    ).not.toThrow();
  });

  it("CONNECT with an echo WITHIN tolerance resolves (absorbs sub-cent gross-up jitter)", () => {
    // tolerance = max(2, floor(10131 * 0.01)) = 101¢. 10131 vs 10130 → within.
    expect(connectDebitDriftToleranceCents(10_131)).toBe(101);
    expect(() =>
      run(
        "CONNECT",
        {
          expectedRoute: "CONNECT",
          expectedTotalDebitCents: 10_130,
          expectedConnectPlanDigest: PLAN_A,
        },
        10_131,
        null,
        PLAN_A,
      ),
    ).not.toThrow();
  });

  it("CONNECT with an echo BEYOND tolerance → DEBIT_DRIFT (carries the current debit)", () => {
    // The plan digest MATCHES so the debit band is the binding check (not the plan digest).
    const err = expectCode(
      () =>
        run(
          "CONNECT",
          {
            expectedRoute: "CONNECT",
            expectedTotalDebitCents: 5_000,
            expectedConnectPlanDigest: PLAN_A,
          },
          10_131,
          null,
          PLAN_A,
        ),
      "DEBIT_DRIFT",
    );
    expect(err.currentTotalDebitCents).toBe(10_131);
  });

  // ── Phase D (G11): CONNECT immutable-PLAN digest binding (mirrors the WISE-set K-3 cases) ──
  it("Phase D (G11): CONNECT money moves, route + debit but NO plan digest → PREVIEW_REQUIRED", () => {
    expectCode(
      () =>
        run(
          "CONNECT",
          { expectedRoute: "CONNECT", expectedTotalDebitCents: 10_131 },
          10_131,
          null,
          PLAN_A,
        ),
      "PREVIEW_REQUIRED",
    );
  });

  it("Phase D (G11): CONNECT equal-total creator SWAP (SAME cents, DIFFERENT plan digest) → DEBIT_DRIFT", () => {
    // Same debit (10_131) within any band, so ONLY the plan digest catches the swap.
    const err = expectCode(
      () =>
        run(
          "CONNECT",
          {
            expectedRoute: "CONNECT",
            expectedTotalDebitCents: 10_131,
            expectedConnectPlanDigest: PLAN_A,
          },
          10_131,
          null,
          PLAN_B,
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

  // ── MIXED (B1 regression): the funding-preview route used to drop the Connect
  // lane's planDigest/fundableCount from the MIXED response, so the modal always
  // echoed `expectedConnectPlanDigest: undefined` back. Pin BOTH directions here so
  // a re-introduced drop of the digest fails a PURE unit test, not just an e2e loop. ──
  it("B1: MIXED, Connect lane moves money, digest echoed from the (fixed) preview payload → resolves (no PREVIEW_REQUIRED loop)", () => {
    expect(() =>
      run(
        "MIXED",
        {
          expectedRoute: "MIXED",
          expectedTotalDebitCents: 10_131,
          expectedConnectPlanDigest: PLAN_A,
        },
        10_131,
        null,
        PLAN_A,
        // Wise lane funds nobody in this close — no Wise echo required.
        0,
      ),
    ).not.toThrow();
  });

  it("B1: MIXED, Connect lane moves money, NO plan digest echoed (the dropped-field bug) → PREVIEW_REQUIRED, every time", () => {
    expectCode(
      () =>
        run(
          "MIXED",
          // expectedConnectPlanDigest omitted — exactly what the buggy route produced
          // (body.connect.planDigest was undefined because the route never forwarded it).
          { expectedRoute: "MIXED", expectedTotalDebitCents: 10_131 },
          10_131,
          null,
          PLAN_A,
          0,
        ),
      "PREVIEW_REQUIRED",
    );
  });

  it("B1: MIXED, BOTH lanes move money, BOTH digests echoed → resolves", () => {
    expect(() =>
      run(
        "MIXED",
        {
          expectedRoute: "MIXED",
          expectedTotalDebitCents: 10_131,
          expectedConnectPlanDigest: PLAN_A,
          expectedWiseTotalCents: 5_000,
          expectedWiseSetDigest: SET_A,
        },
        10_131,
        SET_A,
        PLAN_A,
        5_000,
      ),
    ).not.toThrow();
  });
});
