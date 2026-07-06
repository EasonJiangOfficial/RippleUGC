/**
 * Tests for GET /api/admin/referrals.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

const analyticsMock = vi.hoisted(() => ({
  getReferralProgramSummary: vi.fn(),
  listReferralAttributions: vi.fn(),
  getTopReferrers: vi.fn(),
}));
vi.mock("@/lib/referral/analytics", () => ({
  getReferralProgramSummary: (...a: unknown[]) =>
    analyticsMock.getReferralProgramSummary(...a),
  listReferralAttributions: (...a: unknown[]) =>
    analyticsMock.listReferralAttributions(...a),
  getTopReferrers: (...a: unknown[]) => analyticsMock.getTopReferrers(...a),
}));

import { GET } from "../route";

const summary = {
  clicks: 10,
  signups: 4,
  conversions: 2,
  conversionRate: 50,
  totalPaidOutCents: 5000,
};

const asAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: "admin-1",
    error: null,
  });

const asNonAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });

beforeEach(() => {
  adminAuthMock.requireAdmin.mockReset();
  analyticsMock.getReferralProgramSummary.mockReset();
  analyticsMock.listReferralAttributions.mockReset();
  analyticsMock.getTopReferrers.mockReset();

  analyticsMock.getReferralProgramSummary.mockResolvedValue(summary);
  analyticsMock.listReferralAttributions.mockResolvedValue({
    items: [{ id: "attr_1" }],
    total: 1,
    page: 1,
    limit: 20,
  });
  analyticsMock.getTopReferrers.mockResolvedValue([
    { referrerId: "ref_1", conversions: 2 },
  ]);
});

describe("GET /api/admin/referrals — auth", () => {
  it("non-admin cannot read analytics", async () => {
    asNonAdmin();
    const res = await GET(
      new NextRequest("http://localhost/api/admin/referrals"),
    );
    expect(res.status).toBe(403);
    expect(analyticsMock.getReferralProgramSummary).not.toHaveBeenCalled();
  });

  it("admin receives summary, attributions, and top referrers", async () => {
    asAdmin();
    const res = await GET(
      new NextRequest(
        "http://localhost/api/admin/referrals?page=2&limit=10&status=CONVERTED",
      ),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.summary).toEqual(summary);
    expect(json.attributions).toHaveLength(1);
    expect(json.topReferrers).toHaveLength(1);
    expect(analyticsMock.listReferralAttributions).toHaveBeenCalledWith({
      page: 2,
      limit: 10,
      status: "CONVERTED",
      referrerId: undefined,
    });
    expect(analyticsMock.getTopReferrers).toHaveBeenCalledWith(10);
  });
});
