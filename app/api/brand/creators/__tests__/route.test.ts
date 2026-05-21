/**
 * Tests for GET /api/brand/creators.
 * Validates brand gating, creator aggregation (views, videoCount, platforms,
 * totalPaid) and empty-state handling.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: { findFirst: vi.fn(), create: vi.fn() },
    brandMembership: { findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    scheduledPost: { findMany: vi.fn() },
    postTarget: { groupBy: vi.fn() },
    payment: { groupBy: vi.fn() },
  },
  getServerSession: vi.fn(),
  createId: vi.fn(() => "abcdefghxyz"),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@paralleldrive/cuid2", () => ({ createId: mocks.createId }));

import { GET } from "@/app/api/brand/creators/route";
import { NextRequest } from "next/server";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/brand/creators");
}

function seedBrand(brandId = "brand-1") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: "camp-1",
    brandId,
    userId: brandId,
  });
}

describe("GET /api/brand/creators", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 for unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET(req());
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-brand user", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u", role: "CREATOR" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ role: "CREATOR" });
    const res = await GET(req());
    expect(res.status).toBe(403);
  });

  it("returns empty creators array when brand has no members", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([]);

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.creators).toEqual([]);
  });

  it("aggregates per-creator stats: views, platforms, totalPaid, videoCount", async () => {
    seedBrand("brand-1");
    const joinedAt = new Date("2024-01-01T00:00:00Z");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt,
        creator: {
          id: "creator-A",
          name: "Alice",
          email: "a@ex.com",
          image: null,
        },
      },
      {
        creatorId: "creator-B",
        joinedAt,
        creator: {
          id: "creator-B",
          name: "Bob",
          email: "b@ex.com",
          image: null,
        },
      },
    ]);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      {
        userId: "creator-A",
        platform: "INSTAGRAM",
        username: "alice_ig",
      },
      {
        userId: "creator-A",
        platform: "TIKTOK",
        username: "alice_tt",
      },
      {
        userId: "creator-B",
        platform: "INSTAGRAM",
        username: "bob_ig",
      },
    ]);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      {
        userId: "creator-A",
        targets: [{ viewCount: 500 }, { viewCount: 200 }],
      },
      {
        userId: "creator-A",
        targets: [{ viewCount: 100 }],
      },
      {
        userId: "creator-B",
        targets: [{ viewCount: 50 }],
      },
    ]);
    mocks.prisma.postTarget.groupBy.mockResolvedValue([]);
    mocks.prisma.payment.groupBy.mockResolvedValue([
      { creatorId: "creator-A", _sum: { amount: 300 } },
      { creatorId: "creator-B", _sum: { amount: 0 } },
    ]);

    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    const byId = Object.fromEntries(
      body.creators.map((c: { id: string }) => [c.id, c]),
    );
    expect(byId["creator-A"].totalViews).toBe(800);
    expect(byId["creator-A"].videoCount).toBe(2);
    expect(byId["creator-A"].platforms.sort()).toEqual([
      "INSTAGRAM",
      "TIKTOK",
    ]);
    expect(byId["creator-A"].totalPaid).toBe(300);

    expect(byId["creator-B"].totalViews).toBe(50);
    expect(byId["creator-B"].videoCount).toBe(1);
    expect(byId["creator-B"].platforms).toEqual(["INSTAGRAM"]);
    expect(byId["creator-B"].totalPaid).toBe(0);
  });

  it("only counts published posts inside the brand's campaign (scheduledPost filter)", async () => {
    seedBrand("brand-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt: new Date(),
        creator: { id: "creator-A", name: "A", email: "a@x", image: null },
      },
    ]);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      { userId: "creator-A", targets: [{ viewCount: 42 }] },
    ]);
    mocks.prisma.postTarget.groupBy.mockResolvedValue([]);
    mocks.prisma.payment.groupBy.mockResolvedValue([]);

    await GET(req());

    // Verify scheduledPost.findMany is scoped to campaign.id and status PUBLISHED
    const call = mocks.prisma.scheduledPost.findMany.mock.calls[0][0];
    expect(call.where.campaignId).toBe("camp-1");
    expect(call.where.status).toBe("PUBLISHED");
    expect(call.where.userId.in).toContain("creator-A");
  });

  it("payment query filters to status SENT/CONFIRMED only", async () => {
    seedBrand("brand-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt: new Date(),
        creator: { id: "creator-A", name: "A", email: "a@x", image: null },
      },
    ]);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
    mocks.prisma.postTarget.groupBy.mockResolvedValue([]);
    mocks.prisma.payment.groupBy.mockResolvedValue([]);

    await GET(req());

    const paymentCall = mocks.prisma.payment.groupBy.mock.calls[0][0];
    expect(paymentCall.where.status.in.sort()).toEqual(["CONFIRMED", "SENT"]);
    expect(paymentCall.where.campaignId).toBe("camp-1");
    expect(paymentCall.where.brandId).toBe("brand-1");
  });

  it("returns unique platforms array per creator", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt: new Date(),
        creator: { id: "creator-A", name: "A", email: "a@x", image: null },
      },
    ]);
    // Duplicate INSTAGRAM should dedupe
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      { userId: "creator-A", platform: "INSTAGRAM", username: "ig1" },
      { userId: "creator-A", platform: "INSTAGRAM", username: "ig2" },
      { userId: "creator-A", platform: "TIKTOK", username: "tt1" },
    ]);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
    mocks.prisma.postTarget.groupBy.mockResolvedValue([]);
    mocks.prisma.payment.groupBy.mockResolvedValue([]);

    const res = await GET(req());
    const body = await res.json();
    expect(body.creators[0].platforms).toEqual(["INSTAGRAM", "TIKTOK"]);
    expect(body.creators[0].connectedAccountCount).toBe(3);
  });
});
