/**
 * Tests for GET /api/brand/pay-cycles/[id]/funding-preview — the READ-ONLY
 * close-confirm preview, keyed on the RESOLVED per-creator partition (owner
 * ruling, 2026-07-23: rail + auto payout are set ONLY per creator, no
 * brand-level default — lib/payout/rail-resolution.ts).
 *
 * Covers: act-as blocked (403) before any lookup; a foreign cycle 404s with no
 * existence leak; CONNECT returns the fee breakdown tagged with route (regression,
 * incl. the null-preview 404 + era-guard passthrough); WISE_BATCH returns the
 * Wise-eligible split PLUS (Phase C, gap G3) a balance observation; a creator
 * whose OWN rail is WISE but the lane's kill switch/integration lapsed resolves
 * to LEGACY_MANUAL (warning payload, unchanged shape — no balance fields, NOT the
 * Wise auto-pay promise); and a cycle deleted mid-request 404s on EVERY route
 * (F9), while an unexpected error still propagates.
 *
 * Phase C published response shape (consumed verbatim by D1's close-confirm echo
 * and I1's modal):
 *
 *   type FundingPreviewResponse =
 *     | { route: "CONNECT"; breakdown: FeeBreakdown | null; totalDebitCents: number }
 *     | {
 *         route: "WISE_BATCH";
 *         wiseEligibleTotalCents: number;
 *         eligibleCount: number;
 *         ineligibleCount: number;
 *         eligibleCreatorIds: string[];
 *         digest: string;
 *         availableBalanceCents: number | null; // null on ANY balance-fetch failure
 *         balanceState: "sufficient" | "insufficient" | "unknown";
 *       }
 *     | {
 *         route: "LEGACY_MANUAL";
 *         wiseEligibleTotalCents: number;
 *         eligibleCount: number;
 *         ineligibleCount: number;
 *         eligibleCreatorIds: string[];
 *         digest: string;
 *         // NO chosenMethod — there is no single brand-level rail to name
 *         // anymore (each manual creator may be manual for a DIFFERENT
 *         // reason); railSummary's unsetCount/autoOffCount carry the honest
 *         // breakdown instead. NO availableBalanceCents / balanceState — the
 *         // close pays nobody automatically on this route, so there is
 *         // nothing to fund-check.
 *       }
 *     | { error: string }; // 404 (not found / not caller's brand / mid-request delete)
 *
 * Every response also carries `railSummary` (wiseCount/stripeCount/manualCount/
 * autoOffCount/unsetCount) — the per-rail split the modal renders.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";

const mockRequireBrandSession = vi.fn();
const mockGuardImpersonation = vi.fn();
const mockPayCycleFindUnique = vi.fn();
const mockUserFindUnique = vi.fn();
const mockPayCycleEntryFindMany = vi.fn();
const mockPreview = vi.fn();
const mockResolveRailFacts = vi.fn();
const mockLoadRailOverrides = vi.fn();
const mockWiseSplit = vi.fn();
const mockComputePreviewEntries = vi.fn();
const mockGetWiseBalance = vi.fn();

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    payCycle: {
      findUnique: (...args: unknown[]) => mockPayCycleFindUnique(...args),
    },
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
    },
    // CLOSED/PAID cycles: the route reads the FROZEN persisted entries itself.
    payCycleEntry: {
      findMany: (...args: unknown[]) => mockPayCycleEntryFindMany(...args),
    },
  },
}));
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  previewCycleFundingBreakdown: (...args: unknown[]) => mockPreview(...args),
}));
vi.mock("@/lib/pay-cycle-service", () => ({
  // Fix-round I (I-1): the route computes the OPEN cycle's would-be entries IN MEMORY
  // (a PURE calculator — no PayCycleEntry writes, no cycle-total rewrite, no lock) and
  // threads them to the plan calculators, so the modal shows the REAL debit without the
  // GET ever materialising rows.
  computePreviewPayCycleEntries: (...args: unknown[]) =>
    mockComputePreviewEntries(...args),
}));
// Per-creator rails: the route resolves the SAME per-creator partition the close
// uses. The pure functions (partitionCreatorsByRail / deriveCycleRoute) run REAL
// so the derived route is genuine; only the I/O (facts + overrides) is stubbed.
vi.mock("@/lib/payout/rail-resolution", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/payout/rail-resolution")>();
  return {
    ...actual,
    resolveRailFacts: (...args: unknown[]) => mockResolveRailFacts(...args),
    loadRailOverrides: (...args: unknown[]) => mockLoadRailOverrides(...args),
  };
});

/** Facts fixtures mirroring the pre-partition single-rail routes (lane readiness only — owner ruling 2026-07-23: no brand-level default). */
const FACTS_CONNECT = {
  connectLaneReady: true,
  wiseLaneReady: false,
};
const FACTS_WISE = {
  connectLaneReady: false,
  wiseLaneReady: true,
};
const FACTS_LEGACY_WISE_CHOSEN = {
  connectLaneReady: false,
  wiseLaneReady: false,
};

/** creator-1 explicitly on STRIPE_CONNECT with auto payout ON — the regression baseline most tests below share. */
const OVERRIDES_CONNECT = new Map([
  ["creator-1", { rail: "STRIPE_CONNECT" as const, autoPayout: true }],
]);
/** creator-1 explicitly on WISE with auto payout ON. */
const OVERRIDES_WISE = new Map([
  ["creator-1", { rail: "WISE" as const, autoPayout: true }],
]);
vi.mock("@/lib/payout/wise-eligibility", async (importOriginal) => {
  // computeWiseBalanceState is the REAL implementation (a pure, tiny function)
  // so its edge-case guarantees are exercised end-to-end through the route, not
  // just in its own unit tests.
  const actual =
    await importOriginal<typeof import("@/lib/payout/wise-eligibility")>();
  return {
    ...actual,
    previewWiseEligibilitySplit: (...args: unknown[]) => mockWiseSplit(...args),
  };
});
vi.mock("@/lib/payout/wise-payouts", () => ({
  getWiseAvailableBalance: (...args: unknown[]) => mockGetWiseBalance(...args),
}));

import { GET } from "../route";
import { NextRequest } from "next/server";

function req() {
  return new NextRequest(
    "https://app.example.com/api/brand/pay-cycles/cycle-1/funding-preview",
  );
}
function params(id = "cycle-1") {
  return { params: Promise.resolve({ id }) };
}

const PREVIEW = {
  breakdown: {
    creatorAmountCents: 10_000,
    achFeeCents: 80,
    payoutFeesCents: 50,
    crossBorderFeesCents: 0,
    fxEstimateCents: 0,
  },
  totalDebitCents: 10_130,
  // Per-creator rails: the plan's fundable count + Phase D plan digest ride along.
  fundableCount: 1,
  planDigest: "plan-digest",
};

const SPLIT = {
  wiseEligibleTotalCents: 6_000,
  eligibleCount: 2,
  ineligibleCount: 1,
  eligibleCreatorIds: ["creator-1", "creator-2"],
  digest: "deadbeef",
};

// The would-be entries the PURE preview calculator returns for an OPEN cycle. A
// single positive-pay attached creator, so the payable partition keeps it and the
// lane calculators receive it verbatim (deep-equal) — I-1.
const PREVIEW_ENTRIES = [
  { creatorId: "creator-1", totalPay: new Prisma.Decimal(100) },
];

/** railSummary the route derives for the single-creator CONNECT fixture. */
const CONNECT_RAIL_SUMMARY = {
  wiseCount: 0,
  stripeCount: 1,
  manualCount: 0,
  autoOffCount: 0,
  unsetCount: 0,
};

describe("GET /api/brand/pay-cycles/[id]/funding-preview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue({
      userId: "brand-1",
      brandId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mockGuardImpersonation.mockResolvedValue(null);
    mockPayCycleFindUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "OPEN",
    });
    mockUserFindUnique.mockResolvedValue({ brandPayoutMethod: "STRIPE_CONNECT" });
    mockResolveRailFacts.mockResolvedValue(FACTS_CONNECT);
    // Regression baseline: creator-1 has EXPLICITLY chosen STRIPE_CONNECT with
    // auto payout ON (owner ruling, 2026-07-23 — no brand-level default to
    // inherit; per-test overrides below switch this to WISE/unset/etc).
    mockLoadRailOverrides.mockResolvedValue(OVERRIDES_CONNECT);
    mockPayCycleEntryFindMany.mockResolvedValue(PREVIEW_ENTRIES);
    mockPreview.mockResolvedValue(PREVIEW);
    mockWiseSplit.mockResolvedValue(SPLIT);
    mockComputePreviewEntries.mockResolvedValue(PREVIEW_ENTRIES);
    // Default: a well-funded brand (>= the SPLIT total below), so tests that don't
    // care about balance state get a stable "sufficient" without repeating setup.
    mockGetWiseBalance.mockResolvedValue({ ok: true, availableUsd: 1_000 });
  });

  it("act-as is BLOCKED: guardAdminImpersonation 403s BEFORE any preview is computed", async () => {
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "disabled while impersonating" }, { status: 403 }),
    );

    const res = await GET(req(), params());

    expect(res.status).toBe(403);
    expect(mockPayCycleFindUnique).not.toHaveBeenCalled();
    expect(mockPreview).not.toHaveBeenCalled();
    expect(mockResolveRailFacts).not.toHaveBeenCalled();
    expect(mockGetWiseBalance).not.toHaveBeenCalled();
  });

  it("404s (no existence leak) on a cycle that is not the caller's brand", async () => {
    mockPayCycleFindUnique.mockResolvedValue({ brandId: "brand-OTHER" });

    const res = await GET(req(), params());

    expect(res.status).toBe(404);
    expect(mockGetWiseBalance).not.toHaveBeenCalled();
    expect(mockPreview).not.toHaveBeenCalled();
    expect(mockResolveRailFacts).not.toHaveBeenCalled();
  });

  it("CONNECT route → the fee breakdown tagged route:CONNECT (regression), fed the PURE in-memory entries", async () => {
    const res = await GET(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    // I-1: the preview is fed the would-be entries computed IN MEMORY, never persisted
    // (the Connect-lane scope of a no-override brand IS every payable entry).
    expect(mockPreview).toHaveBeenCalledWith("cycle-1", PREVIEW_ENTRIES);
    expect(json).toEqual({
      route: "CONNECT",
      ...PREVIEW,
      railSummary: CONNECT_RAIL_SUMMARY,
    });
    // Never computed a Wise split on the Connect path.
    expect(mockWiseSplit).not.toHaveBeenCalled();
    // Phase C (gap G3): balance observation is WISE_BATCH-only; CONNECT's shape is
    // unchanged and the balance is never fetched.
    expect(mockGetWiseBalance).not.toHaveBeenCalled();
  });

  it("Fix-round H (F1): CONNECT route with a null preview (no fundable creators) → 200 with the resolved route + a ZERO debit (never a 404 the UI could mistake for 'safe')", async () => {
    mockPreview.mockResolvedValue(null);

    const res = await GET(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    // The modal must always learn the route; nothing is fundable so the debit is 0.
    expect(json).toEqual({
      route: "CONNECT",
      breakdown: null,
      totalDebitCents: 0,
      railSummary: { ...CONNECT_RAIL_SUMMARY, stripeCount: 0, manualCount: 1 },
    });
  });

  it("Fix-round I (I-1): an OPEN cycle's entries are computed PURELY (in memory) and threaded into the preview — no phantom $0, and the GET writes NOTHING", async () => {
    const res = await GET(req(), params());

    expect(res.status).toBe(200);
    // The pure calculator runs for THIS cycle, exactly once, and its result is what the
    // fee breakdown is computed against (the modal number == the number the close binds).
    expect(mockComputePreviewEntries).toHaveBeenCalledWith("cycle-1");
    expect(mockComputePreviewEntries).toHaveBeenCalledTimes(1);
    expect(mockPreview).toHaveBeenCalledWith("cycle-1", PREVIEW_ENTRIES);
    // The mocked prisma exposes ONLY payCycle.findUnique + user.findUnique — no
    // payCycleEntry / update / $transaction. A write attempt would throw "not a function";
    // a 200 here is proof the GET took no write path (I-1: preview is a true read).
  });

  it("Fix-round I (I-1): a CLOSED cycle reads its FROZEN persisted entries — the pure calculator is NOT invoked", async () => {
    mockPayCycleFindUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "CLOSED",
    });

    const res = await GET(req(), params());

    expect(res.status).toBe(200);
    // A frozen cycle must never be re-derived; the route reads the persisted
    // rows itself (payCycleEntry.findMany) and threads them to the calculators.
    expect(mockComputePreviewEntries).not.toHaveBeenCalled();
    expect(mockPayCycleEntryFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { payCycleId: "cycle-1" } }),
    );
    expect(mockPreview).toHaveBeenCalledWith("cycle-1", PREVIEW_ENTRIES);
  });

  it("Fix-round I (I-1): a compute failure that is NOT a mid-request delete propagates (never a fabricated $0 preview the brand could close against)", async () => {
    mockComputePreviewEntries.mockRejectedValue(
      new Error("db connection lost"),
    );

    await expect(GET(req(), params())).rejects.toThrow("db connection lost");
    // The preview must NOT have been computed on a failed calculation.
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it("Fix-round I (I-1): a cycle deleted DURING compute ('Pay cycle not found') → 404 parity, no 500", async () => {
    mockComputePreviewEntries.mockRejectedValue(
      new Error("Pay cycle not found"),
    );

    const res = await GET(req(), params());

    expect(res.status).toBe(404);
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it("WISE_BATCH route → the Wise-eligible split, NO Stripe fee breakdown", async () => {
    mockResolveRailFacts.mockResolvedValue(FACTS_WISE);
    mockLoadRailOverrides.mockResolvedValue(OVERRIDES_WISE);

    const res = await GET(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({
      route: "WISE_BATCH",
      ...SPLIT,
      availableBalanceCents: 100_000, // $1,000 default fixture, >= the $60 eligible total
      balanceState: "sufficient",
      railSummary: {
        wiseCount: 2,
        stripeCount: 0,
        manualCount: 0,
        autoOffCount: 0,
        unsetCount: 0,
      },
    });
    expect(json.breakdown).toBeUndefined();
    // The Connect preview is never run for a Wise-routed brand.
    expect(mockPreview).not.toHaveBeenCalled();
    // I-1: the Wise split is fed the PURE in-memory entries too (4th arg), so the Wise
    // preview never materialises rows either.
    expect(mockWiseSplit).toHaveBeenCalledWith(
      "brand-1",
      "cycle-1",
      expect.anything(),
      PREVIEW_ENTRIES,
    );
    expect(mockGetWiseBalance).toHaveBeenCalledWith("brand-1", "USD");
  });

  describe("Phase C (gap G3): WISE_BATCH balance observation", () => {
    beforeEach(() => {
      mockResolveRailFacts.mockResolvedValue(FACTS_WISE);
      mockLoadRailOverrides.mockResolvedValue(OVERRIDES_WISE);
      // SPLIT's eligible total is 6_000 cents ($60.00) throughout this block.
    });

    it("sufficient: available balance STRICTLY exceeds the eligible total", async () => {
      mockGetWiseBalance.mockResolvedValue({ ok: true, availableUsd: 100 }); // $100.00 = 10_000c

      const res = await GET(req(), params());
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.availableBalanceCents).toBe(10_000);
      expect(json.balanceState).toBe("sufficient");
    });

    it("exact-boundary: available balance EQUAL to the eligible total is sufficient", async () => {
      mockGetWiseBalance.mockResolvedValue({ ok: true, availableUsd: 60 }); // $60.00 = 6_000c, == SPLIT total

      const res = await GET(req(), params());
      const json = await res.json();

      expect(json.availableBalanceCents).toBe(6_000);
      expect(json.balanceState).toBe("sufficient");
    });

    it("insufficient: available balance below the eligible total", async () => {
      mockGetWiseBalance.mockResolvedValue({ ok: true, availableUsd: 59.99 }); // 5_999c < 6_000c

      const res = await GET(req(), params());
      const json = await res.json();

      expect(json.availableBalanceCents).toBe(5_999);
      expect(json.balanceState).toBe("insufficient");
    });

    it("fetch failure → availableBalanceCents null, balanceState unknown (never a guess)", async () => {
      mockGetWiseBalance.mockResolvedValue({
        ok: false,
        error: "Brand hasn't connected Wise",
      });

      const res = await GET(req(), params());
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.availableBalanceCents).toBeNull();
      expect(json.balanceState).toBe("unknown");
    });
  });

  it("Codex F1: a creator's OWN rail is WISE but the kill switch is OFF → LEGACY_MANUAL warning payload (not the Wise promise)", async () => {
    // The facts re-check the kill switch fresh; an unready Wise lane falls to LEGACY.
    mockResolveRailFacts.mockResolvedValue(FACTS_LEGACY_WISE_CHOSEN);
    mockLoadRailOverrides.mockResolvedValue(OVERRIDES_WISE);

    const res = await GET(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.route).toBe("LEGACY_MANUAL");
    // The response is NOT a WISE_BATCH auto-pay payload.
    expect(json.route).not.toBe("WISE_BATCH");
    expect(mockPreview).not.toHaveBeenCalled();
    // Phase C (gap G3): balance observation is WISE_BATCH/MIXED-only — LEGACY_MANUAL
    // never fetches the balance (this route pays nobody automatically). No
    // `chosenMethod` — there is no single brand-level rail to name (owner
    // ruling, 2026-07-23); railSummary's manualCount carries the honest count.
    expect(json).toEqual({
      route: "LEGACY_MANUAL",
      ...SPLIT,
      railSummary: {
        wiseCount: 0,
        stripeCount: 0,
        manualCount: 1,
        autoOffCount: 0,
        unsetCount: 0,
      },
    });
    expect(json.availableBalanceCents).toBeUndefined();
    expect(json.balanceState).toBeUndefined();
    expect(mockGetWiseBalance).not.toHaveBeenCalled();
  });

  it("Codex F1: a creator's OWN rail is WISE but the integration is DISCONNECTED → LEGACY_MANUAL (same as kill switch off)", async () => {
    mockResolveRailFacts.mockResolvedValue(FACTS_LEGACY_WISE_CHOSEN);
    mockLoadRailOverrides.mockResolvedValue(OVERRIDES_WISE);

    const res = await GET(req(), params());
    const json = await res.json();

    expect(json.route).toBe("LEGACY_MANUAL");
    expect(json.availableBalanceCents).toBeUndefined();
    expect(mockGetWiseBalance).not.toHaveBeenCalled();
  });

  it("MUTATION PIN: a creator with NO rail set at all is LEGACY_MANUAL and counted in unsetCount, even though both lanes are fully ready", async () => {
    mockResolveRailFacts.mockResolvedValue(FACTS_CONNECT);
    mockLoadRailOverrides.mockResolvedValue(new Map());

    const res = await GET(req(), params());
    const json = await res.json();

    expect(json.route).toBe("LEGACY_MANUAL");
    expect(json.railSummary).toEqual({
      wiseCount: 0,
      stripeCount: 0,
      manualCount: 1,
      autoOffCount: 0,
      unsetCount: 1,
    });
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it("MIXED route (per-creator rails): both lanes' payloads nested + the split summary", async () => {
    // Both lanes ready; each creator has EXPLICITLY chosen its own rail — no
    // brand-level default involved (owner ruling, 2026-07-23).
    mockResolveRailFacts.mockResolvedValue({
      ...FACTS_CONNECT,
      wiseLaneReady: true,
    });
    mockComputePreviewEntries.mockResolvedValue([
      { creatorId: "creator-1", totalPay: new Prisma.Decimal(100) },
      { creatorId: "creator-2", totalPay: new Prisma.Decimal(50) },
    ]);
    mockLoadRailOverrides.mockResolvedValue(
      new Map([
        ["creator-1", { rail: "STRIPE_CONNECT", autoPayout: true }],
        ["creator-2", { rail: "WISE", autoPayout: true }],
      ]),
    );
    mockWiseSplit.mockResolvedValue({
      ...SPLIT,
      eligibleCount: 1,
      eligibleCreatorIds: ["creator-2"],
      wiseEligibleTotalCents: 5_000,
    });

    const res = await GET(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.route).toBe("MIXED");
    // The Connect plan got ONLY the Connect-lane creator's entry.
    const planEntries = mockPreview.mock.calls[0]?.[1] as Array<{
      creatorId: string;
    }>;
    expect(planEntries.map((e) => e.creatorId)).toEqual(["creator-1"]);
    // The Wise split got ONLY the Wise-lane creator's entry.
    const splitEntries = mockWiseSplit.mock.calls[0]?.[3] as Array<{
      creatorId: string;
    }>;
    expect(splitEntries.map((e) => e.creatorId)).toEqual(["creator-2"]);
    // B1: the MIXED connect payload forwards the FULL preview shape — including
    // planDigest + fundableCount — exactly as the pure-CONNECT branch does, so
    // the modal can echo `expectedConnectPlanDigest` and the close doesn't loop
    // on 409 PREVIEW_REQUIRED forever.
    expect(json.connect).toEqual({ ...PREVIEW });
    expect(json.connect.planDigest).toBe("plan-digest");
    expect(json.wise).toMatchObject({
      wiseEligibleTotalCents: 5_000,
      eligibleCount: 1,
      balanceState: "sufficient",
    });
    expect(json.railSummary).toEqual({
      wiseCount: 1,
      stripeCount: 1,
      manualCount: 0,
      autoOffCount: 0,
      unsetCount: 0,
    });
    // The Wise lane moves money → the balance IS fetched on a mixed preview.
    expect(mockGetWiseBalance).toHaveBeenCalledWith("brand-1", "USD");
  });

  it("B1 regression: MIXED response's connect object carries a non-null planDigest when the Connect lane funds (was dropped → permanent 409 PREVIEW_REQUIRED loop)", async () => {
    mockResolveRailFacts.mockResolvedValue({
      ...FACTS_CONNECT,
      wiseLaneReady: true,
    });
    mockComputePreviewEntries.mockResolvedValue([
      { creatorId: "creator-1", totalPay: new Prisma.Decimal(100) },
      { creatorId: "creator-2", totalPay: new Prisma.Decimal(50) },
    ]);
    mockLoadRailOverrides.mockResolvedValue(
      new Map([
        ["creator-1", { rail: "STRIPE_CONNECT", autoPayout: true }],
        ["creator-2", { rail: "WISE", autoPayout: true }],
      ]),
    );
    mockWiseSplit.mockResolvedValue({
      ...SPLIT,
      eligibleCount: 1,
      eligibleCreatorIds: ["creator-2"],
      wiseEligibleTotalCents: 5_000,
    });

    const res = await GET(req(), params());
    const json = await res.json();

    expect(json.route).toBe("MIXED");
    expect(json.connect.planDigest).not.toBeNull();
    expect(json.connect.planDigest).not.toBeUndefined();
    expect(json.connect.planDigest).toBe(PREVIEW.planDigest);
    expect(json.connect.fundableCount).toBe(PREVIEW.fundableCount);
  });

  it("Codex F9: cycle deleted mid-request on the WISE path (split throws 'Pay cycle not found') → 404", async () => {
    mockResolveRailFacts.mockResolvedValue(FACTS_WISE);
    mockLoadRailOverrides.mockResolvedValue(OVERRIDES_WISE);
    mockWiseSplit.mockRejectedValue(new Error("Pay cycle not found"));

    const res = await GET(req(), params());

    expect(res.status).toBe(404);
  });

  it("C4: cycle deleted mid-request on the CONNECT path (preview throws) → 404, not 500", async () => {
    mockPreview.mockRejectedValue(new Error("Pay cycle not found"));

    const res = await GET(req(), params());

    expect(res.status).toBe(404);
  });

  it("an UNEXPECTED error still propagates (not swallowed as 404)", async () => {
    mockPreview.mockRejectedValue(new Error("db connection lost"));

    await expect(GET(req(), params())).rejects.toThrow("db connection lost");
  });
});
