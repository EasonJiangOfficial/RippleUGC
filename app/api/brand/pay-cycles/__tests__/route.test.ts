/**
 * Tests for GET /api/brand/pay-cycles.
 *
 * Focus: the per-creator-per-cycle enrichment added for the brand payments
 * view — each entry carries a `payoutStatus` derived from the matching Payment
 * (joined on payCycleId + creatorId), and each cycle carries a `totalOwed`
 * figure that EXCLUDES creators whose payout has already settled (SENT /
 * CONFIRMED).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    payCycle: { findMany: vi.fn() },
    payment: { findMany: vi.fn() },
    // Team-member resolution path of requireBrandSession (non-BRAND roles).
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: vi.fn(async () => null),
}));

import { GET } from "@/app/api/brand/pay-cycles/route";
import { NextRequest } from "next/server";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/brand/pay-cycles", {
    method: "GET",
  });
}

function seedBrand(brandId = "brand-1") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
}

/** A non-BRAND-role caller holding a MANAGER seat on the brand's team. */
function seedManager(userId = "coach-1", brandId = "brand-1") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId, role: "MANAGER", brand: { orgType: "BRAND" } },
  ]);
}

describe("GET /api/brand/pay-cycles enrichment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  });

  it("returns 403 for non-brand users (no team seat)", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ role: "CREATOR" });
    const res = await GET(req());
    expect(res.status).toBe(403);
  });

  it("a team MANAGER can GET, scoped to the BRAND's id (not their own userId)", async () => {
    seedManager("coach-1", "brand-1");
    mocks.prisma.payCycle.findMany.mockResolvedValue([]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);

    const where = mocks.prisma.payCycle.findMany.mock.calls[0][0].where;
    expect(where.brandId).toBe("brand-1");
  });

  it("attaches payoutStatus per entry and computes totalOwed excluding settled payouts", async () => {
    seedBrand("brand-1");

    // One cycle, three creators: one already PAID (SENT), one PENDING, one with
    // no Payment row yet (UNPAID).
    mocks.prisma.payCycle.findMany.mockResolvedValue([
      {
        id: "cycle-1",
        campaignId: "camp-1",
        brandId: "brand-1",
        frequency: "MONTHLY",
        status: "CLOSED",
        totalAmount: 300,
        entries: [
          {
            id: "e1",
            creatorId: "creator-paid",
            videoCount: 2,
            totalViews: 1000,
            basePay: 100,
            bonusPay: 0,
            totalPay: 100,
            creator: { name: "Paid Pat", image: null },
          },
          {
            id: "e2",
            creatorId: "creator-pending",
            videoCount: 3,
            totalViews: 2000,
            basePay: 120,
            bonusPay: 0,
            totalPay: 120,
            creator: { name: "Pending Pam", image: null },
          },
          {
            id: "e3",
            creatorId: "creator-unpaid",
            videoCount: 1,
            totalViews: 500,
            basePay: 80,
            bonusPay: 0,
            totalPay: 80,
            creator: { name: "Unpaid Uma", image: null },
          },
        ],
      },
    ]);

    // Payments: PAID creator has a SENT payout; PENDING creator has a PENDING
    // payout; UNPAID creator has none.
    mocks.prisma.payment.findMany.mockResolvedValue([
      { payCycleId: "cycle-1", creatorId: "creator-paid", status: "SENT" },
      { payCycleId: "cycle-1", creatorId: "creator-pending", status: "PENDING" },
    ]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();

    const cycle = body[0];
    const byCreator = Object.fromEntries(
      cycle.entries.map((e: { creatorId: string; payoutStatus: string }) => [
        e.creatorId,
        e.payoutStatus,
      ]),
    );
    expect(byCreator["creator-paid"]).toBe("PAID");
    expect(byCreator["creator-pending"]).toBe("PENDING");
    expect(byCreator["creator-unpaid"]).toBe("UNPAID");

    // totalOwed excludes the settled (PAID) creator: 120 + 80 = 200.
    expect(cycle.totalOwed).toBe(200);
    // Money columns are serialized to plain numbers.
    expect(cycle.totalAmount).toBe(300);
    expect(cycle.entries[0].totalPay).toBe(100);
  });

  it("scopes the Payment lookup to the brand and the returned cycle ids", async () => {
    seedBrand("brand-1");
    mocks.prisma.payCycle.findMany.mockResolvedValue([
      {
        id: "cycle-1",
        campaignId: "camp-1",
        brandId: "brand-1",
        frequency: "MONTHLY",
        status: "OPEN",
        totalAmount: 0,
        entries: [],
      },
    ]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);

    await GET(req());

    expect(mocks.prisma.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          brandId: "brand-1",
          payCycleId: { in: ["cycle-1"] },
        }),
      }),
    );
  });
});
