/**
 * Tests for GET /api/brand/pay-cycles/[id]/funding-preview — the READ-ONLY
 * brand-borne fee-breakdown preview for the close-confirm modal.
 *
 * Covers: act-as is blocked (guardAdminImpersonation → 403) BEFORE any preview is
 * computed; a foreign cycle 404s with no existence leak; the happy path returns the
 * preview JSON; a null preview (Connect off / no fundable creators) 404s.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mockRequireBrandSession = vi.fn();
const mockGuardImpersonation = vi.fn();
const mockPayCycleFindUnique = vi.fn();
const mockUserFindUnique = vi.fn();
const mockPreview = vi.fn();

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
    mockPreview.mockResolvedValue(PREVIEW);
  });

  it("act-as is BLOCKED: guardAdminImpersonation 403s BEFORE any preview is computed (zero preview)", async () => {
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "disabled while impersonating" }, { status: 403 }),
    );

    const res = await GET(req(), params());

    expect(res.status).toBe(403);
    // Never even looked up the cycle or computed the debit.
    expect(mockPayCycleFindUnique).not.toHaveBeenCalled();
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it("404s (no existence leak) on a cycle that is not the caller's brand", async () => {
    mockPayCycleFindUnique.mockResolvedValue({ brandId: "brand-OTHER" });

    const res = await GET(req(), params());

    expect(res.status).toBe(404);
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it("returns the preview JSON for an owned cycle", async () => {
    const res = await GET(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(mockPreview).toHaveBeenCalledWith("cycle-1");
    expect(json).toEqual(PREVIEW);
  });

  it("404s when the preview is null (Connect off / no fundable creators)", async () => {
    mockPreview.mockResolvedValue(null);

    const res = await GET(req(), params());

    expect(res.status).toBe(404);
  });

  it("WISE-routed brand → Wise-branch payload with NO Stripe fee breakdown (never runs the Connect preview)", async () => {
    mockUserFindUnique.mockResolvedValue({ brandPayoutMethod: "WISE" });

    const res = await GET(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({ method: "WISE" });
    expect(json.breakdown).toBeUndefined();
    // The Connect preview is short-circuited for a Wise brand.
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it("C4: cycle deleted mid-request (preview throws 'Pay cycle not found') → 404, not 500", async () => {
    mockPreview.mockRejectedValue(new Error("Pay cycle not found"));

    const res = await GET(req(), params());

    expect(res.status).toBe(404);
  });

  it("C4: an UNEXPECTED preview error still propagates (not swallowed as 404)", async () => {
    mockPreview.mockRejectedValue(new Error("db connection lost"));

    await expect(GET(req(), params())).rejects.toThrow("db connection lost");
  });
});
