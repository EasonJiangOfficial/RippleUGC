/**
 * Tests for GET /api/brand/pay-cycles/[id]/funding-preview — the READ-ONLY
 * close-confirm preview, now keyed on the RESOLVED payout route (Codex F1) so its
 * copy tracks what the close ACTUALLY does, not the brand's chosen method alone.
 *
 * Covers: act-as blocked (403) before any lookup; a foreign cycle 404s with no
 * existence leak; CONNECT returns the fee breakdown tagged with route (regression,
 * incl. the null-preview 404 + era-guard passthrough); WISE_BATCH returns the
 * Wise-eligible split; a WISE-CHOSEN brand whose kill switch/integration lapsed
 * resolves to LEGACY_MANUAL (warning payload, NOT the Wise auto-pay promise); and a
 * cycle deleted mid-request 404s on EVERY route (F9), while an unexpected error
 * still propagates.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mockRequireBrandSession = vi.fn();
const mockGuardImpersonation = vi.fn();
const mockPayCycleFindUnique = vi.fn();
const mockUserFindUnique = vi.fn();
const mockPreview = vi.fn();
const mockResolveRoute = vi.fn();
const mockWiseSplit = vi.fn();
const mockMaterialize = vi.fn();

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
  },
}));
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  previewCycleFundingBreakdown: (...args: unknown[]) => mockPreview(...args),
}));
vi.mock("@/lib/pay-cycle-service", () => ({
  resolvePayoutRoute: (...args: unknown[]) => mockResolveRoute(...args),
  // Fix-round H (F1): the route materialises the OPEN cycle's entries before
  // computing the preview so the modal shows the REAL debit, not a phantom $0.
  materializePayCycleEntriesForPreview: (...args: unknown[]) =>
    mockMaterialize(...args),
}));
vi.mock("@/lib/payout/wise-eligibility", () => ({
  previewWiseEligibilitySplit: (...args: unknown[]) => mockWiseSplit(...args),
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
};

const SPLIT = {
  wiseEligibleTotalCents: 6_000,
  eligibleCount: 2,
  ineligibleCount: 1,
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
    mockPayCycleFindUnique.mockResolvedValue({ brandId: "brand-1" });
    mockUserFindUnique.mockResolvedValue({ brandPayoutMethod: "STRIPE_CONNECT" });
    mockResolveRoute.mockResolvedValue("CONNECT");
    mockPreview.mockResolvedValue(PREVIEW);
    mockWiseSplit.mockResolvedValue(SPLIT);
    mockMaterialize.mockResolvedValue(undefined);
  });

  it("act-as is BLOCKED: guardAdminImpersonation 403s BEFORE any preview is computed", async () => {
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "disabled while impersonating" }, { status: 403 }),
    );

    const res = await GET(req(), params());

    expect(res.status).toBe(403);
    expect(mockPayCycleFindUnique).not.toHaveBeenCalled();
    expect(mockPreview).not.toHaveBeenCalled();
    expect(mockResolveRoute).not.toHaveBeenCalled();
  });

  it("404s (no existence leak) on a cycle that is not the caller's brand", async () => {
    mockPayCycleFindUnique.mockResolvedValue({ brandId: "brand-OTHER" });

    const res = await GET(req(), params());

    expect(res.status).toBe(404);
    expect(mockPreview).not.toHaveBeenCalled();
    expect(mockResolveRoute).not.toHaveBeenCalled();
  });

  it("CONNECT route → the fee breakdown tagged route:CONNECT (regression)", async () => {
    const res = await GET(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(mockPreview).toHaveBeenCalledWith("cycle-1");
    expect(json).toEqual({ route: "CONNECT", ...PREVIEW });
    // Never computed a Wise split on the Connect path.
    expect(mockWiseSplit).not.toHaveBeenCalled();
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
    });
  });

  it("Fix-round H (F1): the OPEN cycle's entries are MATERIALISED (under lock) before the preview is computed — the modal never shows a phantom $0", async () => {
    const res = await GET(req(), params());

    expect(res.status).toBe(200);
    // Materialisation runs, and it runs for THIS cycle, before the fee breakdown.
    expect(mockMaterialize).toHaveBeenCalledWith("cycle-1");
    expect(mockMaterialize).toHaveBeenCalledTimes(1);
  });

  it("Fix-round H (F1): a materialise failure that is NOT a mid-request delete propagates (never a fabricated $0 preview the brand could close against)", async () => {
    mockMaterialize.mockRejectedValue(new Error("boundary lock timeout"));

    await expect(GET(req(), params())).rejects.toThrow("boundary lock timeout");
    // The preview must NOT have been computed on a half-materialised cycle.
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it("Fix-round H (F1): a cycle deleted DURING materialise ('Pay cycle not found') → 404 parity, no 500", async () => {
    mockMaterialize.mockRejectedValue(new Error("Pay cycle not found"));

    const res = await GET(req(), params());

    expect(res.status).toBe(404);
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it("WISE_BATCH route → the Wise-eligible split, NO Stripe fee breakdown", async () => {
    mockUserFindUnique.mockResolvedValue({ brandPayoutMethod: "WISE" });
    mockResolveRoute.mockResolvedValue("WISE_BATCH");

    const res = await GET(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({ route: "WISE_BATCH", ...SPLIT });
    expect(json.breakdown).toBeUndefined();
    // The Connect preview is never run for a Wise-routed brand.
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it("Codex F1: WISE chosen but kill switch OFF → LEGACY_MANUAL warning payload (not the Wise promise)", async () => {
    mockUserFindUnique.mockResolvedValue({ brandPayoutMethod: "WISE" });
    // resolvePayoutRoute re-checks the kill switch fresh and falls to LEGACY.
    mockResolveRoute.mockResolvedValue("LEGACY_MANUAL");

    const res = await GET(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.route).toBe("LEGACY_MANUAL");
    expect(json.chosenMethod).toBe("WISE");
    // The response is NOT a WISE_BATCH auto-pay payload.
    expect(json.route).not.toBe("WISE_BATCH");
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it("Codex F1: WISE chosen but integration DISCONNECTED → LEGACY_MANUAL (same as kill switch off)", async () => {
    mockUserFindUnique.mockResolvedValue({ brandPayoutMethod: "WISE" });
    mockResolveRoute.mockResolvedValue("LEGACY_MANUAL");

    const res = await GET(req(), params());
    const json = await res.json();

    expect(json.route).toBe("LEGACY_MANUAL");
    expect(json.chosenMethod).toBe("WISE");
  });

  it("Codex F9: cycle deleted mid-request on the WISE path (split throws 'Pay cycle not found') → 404", async () => {
    mockUserFindUnique.mockResolvedValue({ brandPayoutMethod: "WISE" });
    mockResolveRoute.mockResolvedValue("WISE_BATCH");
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
