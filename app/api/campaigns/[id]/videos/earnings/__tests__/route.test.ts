/**
 * Tests for GET /api/campaigns/[id]/videos/earnings — the creator-lens twin
 * of the brand's per-creator video breakdown (same shared builder,
 * lib/video-earnings buildVideoEarningsBreakdown).
 *
 * Covers:
 *  - 401 unauthenticated
 *  - 404 when the campaign doesn't belong to the acting user (no platformPost
 *    query runs — no data leak)
 *  - scoping: posts on the creator's currently-connected accounts attached to
 *    THIS campaign only (disconnectedAt: null)
 *  - PARITY with the brand lens: the spec's hand-computed STACK fixture
 *    (2-platform group + standalone post) returns the exact same canonical
 *    attribution the brand route shows for the same posts
 *  - the brand's Mark Irrelevant flag is REFLECTED on the creator lens:
 *    flagged rows come back dimmed ($0, markedIrrelevant: true) but the
 *    creator response carries no verb (sync without the brand-only control)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn() },
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "../route";

const USER_ID = "creator-1";
const CAMPAIGN_ID = "camp-1";

function req() {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/videos/earnings`,
  );
}
const params = { params: Promise.resolve({ id: CAMPAIGN_ID }) };

/** The campaign pay-rate select shape (the creator's brand-linked copy). */
function campaignRate(over: Partial<Record<string, unknown>> = {}) {
  return {
    paymentPerVideo: 25,
    basePayMinViews: 1000,
    viewBonuses: [{ views: 100000, bonus: 100 }],
    viewBonusMode: "STACK",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    ...over,
  };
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
    markedIrrelevantAt: null,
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
  mockRequireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mockPrisma.campaign.findFirst.mockResolvedValue(campaignRate());
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

describe("GET /api/campaigns/[id]/videos/earnings — auth", () => {
  it("returns 401 when not authenticated", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET(req(), params);
    expect(res.status).toBe(401);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("returns 404 for a campaign the acting user does not own", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(null);
    const res = await GET(req(), params);
    expect(res.status).toBe(404);
    // Ownership is pinned in the query itself...
    expect(mockPrisma.campaign.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CAMPAIGN_ID, userId: USER_ID },
      }),
    );
    // ...and no breakdown data is ever fetched for a foreign campaign.
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("scopes posts to the user's currently-connected accounts on THIS campaign", async () => {
    await GET(req(), params);
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          connectedAccount: {
            userId: USER_ID,
            campaignId: CAMPAIGN_ID,
            // Mirrors the brand lens: a disconnected account's old videos
            // no longer count or pay on either side.
            disconnectedAt: null,
          },
        },
      }),
    );
  });
});

describe("GET /api/campaigns/[id]/videos/earnings — brand-lens parity", () => {
  // The SAME hand-computed STACK fixture the brand route test pins:
  //   group uv-1: IG 30k + TT 90k → best TT 90k
  //   standalone: TT 30k
  //   aggregate views 120k ≥ 100k → ONE $100 bonus
  //   STACK total = 25 + 25 + 100 = $150
  //   attribution by view share: group 0.75 → $75 bonus ($100 total);
  //   solo 0.25 → $25 bonus ($50 total). Rows sum to the total exactly.
  function stackFixture() {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp({
        id: "pp-ig",
        platform: "INSTAGRAM",
        viewCount: 30000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      pp({
        id: "pp-tt",
        platform: "TIKTOK",
        viewCount: 90000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      pp({ id: "pp-solo", platform: "TIKTOK", viewCount: 30000 }),
    ]);
  }

  it("returns the EXACT numbers the brand sees for the same posts (STACK)", async () => {
    stackFixture();
    const res = await GET(req(), params);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.totalEarnings).toBe(150);
    expect(body.bonus.amount).toBe(100);

    const group = body.videos.find(
      (v: { earningId: string }) => v.earningId === "uv-1",
    );
    const solo = body.videos.find(
      (v: { earningId: string }) => v.earningId === "pp-solo",
    );
    expect(group.attributedBonus).toBe(75);
    expect(group.attributedTotal).toBe(100);
    expect(solo.attributedBonus).toBe(25);
    expect(solo.attributedTotal).toBe(50);
    // Per-video display amounts reconcile with the canonical total.
    expect(group.attributedTotal + solo.attributedTotal).toBe(
      body.totalEarnings,
    );
    // The group row carries the per-platform versions, best-first.
    expect(group.platforms.map((p: { postId: string }) => p.postId)).toEqual([
      "pp-tt",
      "pp-ig",
    ]);
  });

  it("REPLACE-dominated parity: the bonus pool is the pay, shares sum to the total", async () => {
    stackFixture();
    mockPrisma.campaign.findFirst.mockResolvedValue(
      campaignRate({ viewBonusMode: "REPLACE" }),
    );
    const res = await GET(req(), params);
    const body = await res.json();

    // REPLACE: max(baseSum 50, bonus 100) = 100.
    expect(body.totalEarnings).toBe(100);
    const group = body.videos.find(
      (v: { earningId: string }) => v.earningId === "uv-1",
    );
    const solo = body.videos.find(
      (v: { earningId: string }) => v.earningId === "pp-solo",
    );
    expect(group.attributedTotal).toBe(75);
    expect(solo.attributedTotal).toBe(25);
  });
});

describe("GET /api/campaigns/[id]/videos/earnings — brand flags reflected", () => {
  it("a brand-flagged video comes back dimmed ($0, markedIrrelevant) on the creator lens", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp({ id: "pp-keep", viewCount: 5000 }),
      pp({
        id: "pp-irr",
        viewCount: 9000,
        markedIrrelevantAt: new Date("2026-05-02T00:00:00Z"),
      }),
    ]);
    const res = await GET(req(), params);
    const body = await res.json();

    const irr = body.videos.find(
      (v: { earningId: string }) => v.earningId === "pp-irr",
    );
    // The row STAYS visible (the creator sees the brand's call) but pays $0
    // and is flagged so the UI dims it. No undo verb exists on this lens —
    // the irrelevant API is brand-only (see app/api/brand/posts/[id]/
    // irrelevant authz tests).
    expect(irr.markedIrrelevant).toBe(true);
    expect(irr.attributedTotal).toBe(0);
    // Only the kept video pays.
    expect(body.totalEarnings).toBe(25);
  });

  it("an excluded (unmatched-for-pay) video pays $0 on the creator lens too", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp({ id: "pp-x", viewCount: 5000, excludeFromEarnings: true }),
    ]);
    const res = await GET(req(), params);
    const body = await res.json();
    expect(body.videos[0].excluded).toBe(true);
    expect(body.videos[0].attributedTotal).toBe(0);
    expect(body.totalEarnings).toBe(0);
  });
});

describe("GET /api/campaigns/[id]/videos/earnings — brand pay override parity", () => {
  it("a brand-set manualEarningsOverride shows the SAME number on the creator lens", async () => {
    // The brand's click-to-edit override (PATCH /api/brand/posts/[id]/
    // override) writes PlatformPost.manualEarningsOverride; both lenses run
    // the shared builder, so the creator panel must show the override
    // amount with hasOverride: true — no display-only math anywhere.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp({ id: "pp-ov", viewCount: 5000, manualEarningsOverride: 42.5 }),
    ]);
    const res = await GET(req(), params);
    const body = await res.json();
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].hasOverride).toBe(true);
    expect(body.videos[0].totalPay).toBe(42.5);
    expect(body.videos[0].attributedTotal).toBe(42.5);
    expect(body.totalEarnings).toBe(42.5);
  });

  it("surfaces the brand override ATTRIBUTION (source/orig/reason) to the creator", async () => {
    // The route selects the attribution columns and the shared builder passes
    // them through, so the creator lens can render "Adjusted by your brand:
    // $orig → $new (reason)".
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp({
        id: "pp-ov",
        viewCount: 5000,
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
        overrideOriginalCents: 2500,
        overrideReason: "Loyalty bonus",
      }),
    ]);
    const res = await GET(req(), params);
    const body = await res.json();
    expect(body.videos[0].overrideSource).toBe("BRAND");
    expect(body.videos[0].overrideOriginalCents).toBe(2500);
    expect(body.videos[0].overrideReason).toBe("Loyalty bonus");
  });
});
