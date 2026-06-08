/**
 * Tests for GET /api/brand/creators/[id]/videos
 *
 * Covers:
 *  - 401 when unauthenticated
 *  - 403 when the creator is not a member of the caller's brand
 *  - computed pay: base/bonus at the campaign's current rate
 *  - manualEarningsOverride wins over computed pay
 *  - excludeFromEarnings → $0 / excluded
 *  - cross-platform group (unifiedVideoId) collapses to ONE video paid on the
 *    best (most-viewed) platform
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    brandMembership: { findUnique: vi.fn() },
    platformPost: { findMany: vi.fn() },
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { GET } from "@/app/api/brand/creators/[id]/videos/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";

function params(id = CREATOR_ID) {
  return { params: Promise.resolve({ id }) };
}
function req() {
  return new NextRequest("http://localhost/api/brand/creators/x/videos");
}

function authedBrand() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
}

/** A PlatformPost row shaped as the route selects it. */
function pp(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "pp-1",
    platform: "TIKTOK",
    viewCount: 0,
    mediaUrl: null,
    postedAt: new Date("2026-05-01T00:00:00Z"),
    excludeFromEarnings: false,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    manualEarningsOverride: null,
    unifiedVideoLink: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  authedBrand();
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
  mocks.getOrCreateBrandCampaign.mockResolvedValue({
    id: "camp-1",
    paymentPerVideo: 25,
    basePayMinViews: 1000,
    viewBonuses: [{ views: 100000, bonus: 100 }],
    viewBonusMode: "REPLACE",
  });
});

describe("GET /api/brand/creators/[id]/videos — auth", () => {
  it("returns 401 when not authenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET(req(), params());
    expect(res.status).toBe(401);
  });

  it("returns 403 when the creator is not a member of the brand", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await GET(req(), params());
    expect(res.status).toBe(403);
    // Must NOT leak the breakdown — no platformPost query runs.
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("scopes the platformPost query to this brand's campaign + creator", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    await GET(req(), params());
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          connectedAccount: { userId: CREATOR_ID, campaignId: "camp-1" },
        },
      }),
    );
  });
});

describe("GET /api/brand/creators/[id]/videos — computed pay", () => {
  it("pays base when views clear the min-views gate", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp({ id: "pp-base", viewCount: 5000 }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].basePay).toBe(25);
    expect(body.videos[0].totalPay).toBe(25);
    expect(body.totalEarnings).toBe(25);
  });

  it("pays $0 base when views are under the min-views gate", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp({ id: "pp-low", viewCount: 500 }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos[0].basePay).toBe(0);
    expect(body.videos[0].totalPay).toBe(0);
  });

  it("manualEarningsOverride wins over computed pay", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp({ id: "pp-ov", viewCount: 5000, manualEarningsOverride: 99 }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos[0].hasOverride).toBe(true);
    expect(body.videos[0].totalPay).toBe(99);
    // Base/bonus are bypassed entirely by the override.
    expect(body.videos[0].basePay).toBe(0);
  });

  it("excludeFromEarnings → $0 and flagged excluded", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp({ id: "pp-x", viewCount: 5000, excludeFromEarnings: true }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos[0].excluded).toBe(true);
    expect(body.videos[0].totalPay).toBe(0);
    expect(body.totalEarnings).toBe(0);
  });

  it("collapses a cross-platform group into ONE video paid on the best platform", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp({
        id: "pp-ig",
        platform: "INSTAGRAM",
        viewCount: 2000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      pp({
        id: "pp-tt",
        platform: "TIKTOK",
        viewCount: 8000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    // One group, not two — paid ONCE.
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].earningId).toBe("uv-1");
    expect(body.videos[0].unifiedVideoId).toBe("uv-1");
    // Best platform (TikTok, 8000 views) drives pay + reported views.
    expect(body.videos[0].bestPlatform).toBe("TIKTOK");
    expect(body.videos[0].views).toBe(8000);
    expect(body.videos[0].basePay).toBe(25);
    // Base pay charged ONCE despite two platform rows.
    expect(body.totalEarnings).toBe(25);
  });
});
