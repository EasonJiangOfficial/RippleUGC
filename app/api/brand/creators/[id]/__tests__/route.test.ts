/**
 * Tests for GET /api/brand/creators/[id].
 * Validates membership gating, time-series shape (90 days / 12 months),
 * platform totals, and topVideos sort order.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    campaign: { findFirst: vi.fn(), create: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    scheduledPost: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn() },
    payment: { findMany: vi.fn(), aggregate: vi.fn() },
  },
  getServerSession: vi.fn(),
  createId: vi.fn(() => "abcdefghxyz"),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@paralleldrive/cuid2", () => ({ createId: mocks.createId }));

import { GET } from "@/app/api/brand/creators/[id]/route";
import { NextRequest } from "next/server";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/brand/creators/creator-A");
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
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

function seedBaseline() {
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
  mocks.prisma.payment.findMany.mockResolvedValue([]);
  mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } });
}

describe("GET /api/brand/creators/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 403 when caller is not a BRAND", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ role: "CREATOR" });

    const res = await GET(req(), params("creator-A"));
    expect(res.status).toBe(403);
  });

  it("returns 404 when creator is not a BrandMembership member", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await GET(req(), params("creator-A"));
    expect(res.status).toBe(404);
  });

  it("returns creator detail when member", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date("2024-01-01"),
      creator: {
        id: "creator-A",
        name: "Alice",
        email: "a@x.com",
        image: null,
      },
    });
    seedBaseline();

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.creator.id).toBe("creator-A");
    expect(body.creator.name).toBe("Alice");
  });

  it("viewsOverTime has 91 entries (inclusive 90 days ago through today)", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    seedBaseline();

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();
    // The route iterates from ninetyDaysAgo through now inclusive, yielding 91 points.
    expect(body.viewsOverTime.length).toBeGreaterThanOrEqual(90);
    expect(body.viewsOverTime.length).toBeLessThanOrEqual(92);
    for (const entry of body.viewsOverTime) {
      expect(entry).toHaveProperty("date");
      expect(entry).toHaveProperty("views");
    }
  });

  it("earningsPerMonth has 12-13 entries spanning last 12 months", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    seedBaseline();

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();
    // Loop walks month-by-month from twelveMonthsAgo to now inclusive → 12 or 13 depending on date
    expect(body.earningsPerMonth.length).toBeGreaterThanOrEqual(12);
    expect(body.earningsPerMonth.length).toBeLessThanOrEqual(13);
    for (const entry of body.earningsPerMonth) {
      expect(entry.month).toMatch(/^\d{4}-\d{2}$/);
      expect(typeof entry.earnings).toBe("number");
    }
  });

  it("topVideos sorted by views descending", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    const now = new Date();
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      {
        id: "pp1",
        platform: "INSTAGRAM",
        viewCount: 100,
        mediaUrl: "m1",
        postedAt: now,
      },
      {
        id: "pp2",
        platform: "TIKTOK",
        viewCount: 5000,
        mediaUrl: "m2",
        postedAt: now,
      },
      {
        id: "pp3",
        platform: "INSTAGRAM",
        viewCount: 500,
        mediaUrl: "m3",
        postedAt: now,
      },
    ]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);
    mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } });

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    expect(body.topVideos.map((v: { views: number }) => v.views)).toEqual([
      5000, 500, 100,
    ]);
  });

  it("includes YOUTUBE in creator.platforms when a YouTube account is connected", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    seedBaseline();
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      { id: "ca-yt", platform: "YOUTUBE", username: "alice_yt" },
      { id: "ca-ig", platform: "INSTAGRAM", username: "alice_ig" },
    ]);

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.creator.platforms).toContain("YOUTUBE");
    expect(body.creator.platforms).toEqual(["INSTAGRAM", "YOUTUBE"]);
    expect(body.creator.connectedAccountCount).toBe(2);
  });

  it("viewsPerPlatform counts YouTube and Facebook views instead of dropping them", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    const now = new Date();
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      { id: "1", platform: "YOUTUBE", viewCount: 300, mediaUrl: null, postedAt: now },
      { id: "2", platform: "FACEBOOK", viewCount: 40, mediaUrl: null, postedAt: now },
      { id: "3", platform: "INSTAGRAM", viewCount: 100, mediaUrl: null, postedAt: now },
    ]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);
    mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } });

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    expect(body.viewsPerPlatform.youtube).toBe(300);
    expect(body.viewsPerPlatform.facebook).toBe(40);
    expect(body.viewsPerPlatform.instagram).toBe(100);
    expect(body.viewsPerPlatform.tiktok).toBe(0);
    // All four platform buckets reconcile with the time-series total — the
    // old accumulator lost the YouTube/Facebook share here.
    const platformSum =
      body.viewsPerPlatform.instagram +
      body.viewsPerPlatform.tiktok +
      body.viewsPerPlatform.youtube +
      body.viewsPerPlatform.facebook;
    const overTimeSum = body.viewsOverTime.reduce(
      (acc: number, e: { views: number }) => acc + e.views,
      0,
    );
    expect(platformSum).toBe(440);
    expect(overTimeSum).toBe(440);
  });

  it("viewsPerPlatform totals match sum of viewsOverTime total", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    const now = new Date();
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      { id: "1", platform: "INSTAGRAM", viewCount: 100, mediaUrl: null, postedAt: now },
      { id: "2", platform: "TIKTOK", viewCount: 200, mediaUrl: null, postedAt: now },
      { id: "3", platform: "INSTAGRAM", viewCount: 50, mediaUrl: null, postedAt: now },
    ]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);
    mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } });

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    const platformSum =
      body.viewsPerPlatform.instagram + body.viewsPerPlatform.tiktok;
    const overTimeSum = body.viewsOverTime.reduce(
      (acc: number, e: { views: number }) => acc + e.views,
      0,
    );
    expect(platformSum).toBe(350);
    expect(overTimeSum).toBe(350);
    expect(platformSum).toBe(overTimeSum);
  });
});
