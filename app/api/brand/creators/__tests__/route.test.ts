/**
 * Tests for GET /api/brand/creators.
 * Validates brand gating, creator aggregation (views, videoCount, platforms,
 * totalPaid) and empty-state handling.
 *
 * Views/videoCount are sourced from PlatformPost (the real metrics store)
 * through the brand DISPLAY lens (orgVisibleAccountWhere) — the same
 * population as the handle chips. NOT PostTarget.viewCount, which is
 * empty/vestigial, and NOT the canonical campaign.brandId pin.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    campaign: { findFirst: vi.fn(), create: vi.fn(), findMany: vi.fn() },
    brandMembership: { findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn() },
    postTarget: { groupBy: vi.fn() },
    payment: { groupBy: vi.fn() },
    // Team-member resolution path of requireBrandSession (non-BRAND roles).
    brandTeamMember: { findMany: vi.fn() },
    // Marketplace publicProfileUrl batch lookup used to hit portfolio.findMany.
    // getPublicProfileUrls now reads User.marketplaceSlug via user.findMany.
    portfolio: { findMany: vi.fn() },
    // Progress-log roster embed (latest entry per creator).
    progressLogEntry: { findMany: vi.fn() },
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

/** A PlatformPost row shaped as lib/brand-view-stats selects it. */
let fixtureId = 0;
function pp(
  userId: string,
  viewCount: number | null,
  unifiedVideoId: string | null = null,
) {
  return {
    id: `row-${++fixtureId}`, platform: "INSTAGRAM", platformPostId: `post-${fixtureId}`,
    permalinkUrl: null, connectedAccountId: `account-${userId}`, postedAt: null,
    likeCount: null, commentCount: null, shareCount: null, savedCount: null,
    scheduledPostTarget: null, facebookCrosspostTarget: null,
    viewCount,
    connectedAccount: { userId, username: null, campaignId: null },
    unifiedVideoLink: unifiedVideoId ? { unifiedVideoId } : null,
  };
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

/** A non-BRAND-role caller holding a MANAGER seat on the brand's team. */
function seedManager(userId = "coach-1", brandId = "brand-1") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId, role: "MANAGER", brand: { orgType: "BRAND" } },
  ]);
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: "camp-1",
    brandId,
    userId: brandId,
  });
}

describe("GET /api/brand/creators", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: no team seats, no platform posts unless a test overrides.
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    mocks.prisma.postTarget.groupBy.mockResolvedValue([]);
    mocks.prisma.payment.groupBy.mockResolvedValue([]);
    mocks.prisma.user.findMany.mockResolvedValue([]);
    mocks.prisma.portfolio.findMany.mockResolvedValue([]);
    mocks.prisma.progressLogEntry.findMany.mockResolvedValue([]);
    // Deal chips: THIS brand's own non-archived campaigns per member.
    mocks.prisma.campaign.findMany.mockResolvedValue([]);
  });

  it("returns 401 for unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET(req());
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-brand user (no team seat)", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u", role: "CREATOR" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ role: "CREATOR" });
    const res = await GET(req());
    expect(res.status).toBe(403);
  });

  it("a team MANAGER can GET, with the roster scoped to the BRAND's id (not their own userId)", async () => {
    seedManager("coach-1", "brand-1");
    const joinedAt = new Date("2024-01-01T00:00:00Z");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt,
        creator: { id: "creator-A", name: "Alice", email: "a@ex.com", image: null },
      },
    ]);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp("creator-A", 700),
    ]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creators).toHaveLength(1);
    expect(body.creators[0].id).toBe("creator-A");
    expect(body.creators[0].totalViews).toBe(700);

    // The membership query keys on the BRAND org id, never the coach's id.
    expect(mocks.prisma.brandMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: "brand-1" } }),
    );
    // The payment aggregation is brand-scoped too.
    const paymentWhere = mocks.prisma.payment.groupBy.mock.calls[0][0].where;
    expect(paymentWhere.brandId).toBe("brand-1");
  });

  it("threads the membership's org-assigned status into the summary (and includes the relation in the SAME read — no N+1)", async () => {
    seedBrand();
    const joinedAt = new Date("2024-01-01T00:00:00Z");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt,
        creator: { id: "creator-A", name: "Alice", email: "a@ex.com", image: null },
        status: { id: "s1", label: "Onboarding", color: "#112233" },
      },
      {
        creatorId: "creator-B",
        joinedAt,
        creator: { id: "creator-B", name: "Bob", email: "b@ex.com", image: null },
        status: null,
      },
    ]);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    const byId = Object.fromEntries(
      body.creators.map((c: { id: string }) => [c.id, c]),
    );
    expect(byId["creator-A"].status).toEqual({
      id: "s1",
      label: "Onboarding",
      color: "#112233",
    });
    expect(byId["creator-B"].status).toBeNull();

    // The status relation rides the existing membership query.
    const membershipCall =
      mocks.prisma.brandMembership.findMany.mock.calls[0][0];
    expect(membershipCall.include.status).toEqual({
      select: { id: true, label: true, color: true },
    });
  });

  it("threads the membership's progress-tracker fields into the summary (phase relation rides the SAME read — no N+1)", async () => {
    seedBrand();
    const joinedAt = new Date("2024-01-01T00:00:00Z");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt,
        creator: { id: "creator-A", name: "Alice", email: "a@ex.com", image: null },
        status: null,
        trackerLight: "GREEN",
        trackerStartDate: new Date("2026-07-01T00:00:00.000Z"),
        trackerMilestone: "Hit 10 videos",
        trackerNotes: "Waiting on assets",
        trackerPhase: { id: "p1", label: "Ramping", sortOrder: 0 },
      },
      {
        creatorId: "creator-B",
        joinedAt,
        creator: { id: "creator-B", name: "Bob", email: "b@ex.com", image: null },
        status: null,
        trackerLight: null,
        trackerStartDate: null,
        trackerMilestone: null,
        trackerNotes: null,
        trackerPhase: null,
      },
    ]);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    const byId = Object.fromEntries(
      body.creators.map((c: { id: string }) => [c.id, c]),
    );
    expect(byId["creator-A"].tracker).toEqual({
      light: "GREEN",
      startDate: "2026-07-01T00:00:00.000Z",
      milestone: "Hit 10 videos",
      notes: "Waiting on assets",
      phase: { id: "p1", label: "Ramping", sortOrder: 0 },
    });
    expect(byId["creator-B"].tracker).toEqual({
      light: null,
      startDate: null,
      milestone: null,
      notes: null,
      phase: null,
    });

    // The phase relation rides the existing membership query (scalars come free
    // with `include`; only the relation must be requested).
    const membershipCall =
      mocks.prisma.brandMembership.findMany.mock.calls[0][0];
    expect(membershipCall.include.trackerPhase).toEqual({
      select: { id: true, label: true, sortOrder: true },
    });
  });

  it("threads the member's latest progress-log entry into the summary (null when none, truncated preview otherwise)", async () => {
    seedBrand();
    const joinedAt = new Date("2024-01-01T00:00:00Z");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt,
        creator: { id: "creator-A", name: "Alice", email: "a@ex.com", image: null },
      },
      {
        creatorId: "creator-B",
        joinedAt,
        creator: { id: "creator-B", name: "Bob", email: "b@ex.com", image: null },
      },
    ]);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.progressLogEntry.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        authorRole: "MEMBER",
        entryDate: new Date("2026-07-22T00:00:00.000Z"),
        body: "Posted 3 reels today",
      },
    ]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    const byId = Object.fromEntries(
      body.creators.map((c: { id: string }) => [c.id, c]),
    );
    expect(byId["creator-A"].latestEntry).toEqual({
      authorRole: "MEMBER",
      entryDate: "2026-07-22T00:00:00.000Z",
      bodyPreview: "Posted 3 reels today",
    });
    expect(byId["creator-B"].latestEntry).toBeNull();

    // ONE query per creator id (latest-per-creator via distinct), scoped to
    // this brand — never fetching cross-org entries.
    const call = mocks.prisma.progressLogEntry.findMany.mock.calls[0][0];
    expect(call.where).toEqual({
      brandId: "brand-1",
      creatorId: { in: ["creator-A", "creator-B"] },
    });
    expect(call.distinct).toEqual(["creatorId"]);
  });

  it("returns empty creators array when brand has no members", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([]);

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.creators).toEqual([]);
  });

  it("aggregates per-creator stats from PlatformPost: views, platforms, totalPaid, videoCount", async () => {
    seedBrand("brand-1");
    const joinedAt = new Date("2024-01-01T00:00:00Z");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt,
        creator: { id: "creator-A", name: "Alice", email: "a@ex.com", image: null },
      },
      {
        creatorId: "creator-B",
        joinedAt,
        creator: { id: "creator-B", name: "Bob", email: "b@ex.com", image: null },
      },
    ]);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      { userId: "creator-A", platform: "INSTAGRAM", username: "alice_ig" },
      { userId: "creator-A", platform: "TIKTOK", username: "alice_tt" },
      { userId: "creator-B", platform: "INSTAGRAM", username: "bob_ig" },
    ]);
    // creator-A: two standalone videos (700 + 100 = 800, count 2)
    // creator-B: one standalone video (50, count 1)
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp("creator-A", 700),
      pp("creator-A", 100),
      pp("creator-B", 50),
    ]);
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
    expect(byId["creator-A"].platforms.sort()).toEqual(["INSTAGRAM", "TIKTOK"]);
    expect(byId["creator-A"].totalPaid).toBe(300);

    expect(byId["creator-B"].totalViews).toBe(50);
    expect(byId["creator-B"].videoCount).toBe(1);
    expect(byId["creator-B"].platforms).toEqual(["INSTAGRAM"]);
    expect(byId["creator-B"].totalPaid).toBe(0);
  });

  it("uses best-copy views for display and all copies for CPM", async () => {
    seedBrand("brand-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt: new Date(),
        creator: { id: "creator-A", name: "A", email: "a@x", image: null },
      },
    ]);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    // Same video on IG+TikTok (unified "uv1") + one standalone.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      { ...pp("creator-A", 1000, "uv1"), connectedAccount: { userId: "creator-A", campaign: { brandId: "brand-1" } } },
      { ...pp("creator-A", 400, "uv1"), platform: "TIKTOK", connectedAccount: { userId: "creator-A", campaign: { brandId: "brand-1" } } },
      { ...pp("creator-A", 50), connectedAccount: { userId: "creator-A", campaign: { brandId: "brand-1" } } },
    ]);

    const res = await GET(req());
    const body = await res.json();
    const a = body.creators.find((c: { id: string }) => c.id === "creator-A");
    // Display matches the tiles; CPM retains the deduped all-platform sum.
    expect(a.totalViews).toBe(1050);
    expect(a.payableViews).toBe(1450);
    expect(a.videoCount).toBe(2);
  });

  it("aggregates from PlatformPost across the display lens, not the canonical campaign pin", async () => {
    seedBrand("brand-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt: new Date(),
        creator: { id: "creator-A", name: "A", email: "a@x", image: null },
      },
    ]);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([pp("creator-A", 42)]);

    await GET(req());

    // Same DISPLAY where as the handle chips: this brand's campaigns PLUS
    // campaignless and personal-campaign accounts. The old canonical pin
    // (`campaign: { brandId }`) dropped every campaignless account to 0.
    const call = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(call.where.connectedAccount.userId.in).toContain("creator-A");
    expect(call.where.connectedAccount.disconnectedAt).toBeNull();
    expect(call.where.connectedAccount.OR).toEqual([
      { campaign: { brandId: "brand-1" } },
      { campaignId: null },
      { campaign: { brandId: null } },
    ]);
    expect(call.where.markedIrrelevantAt).toBeNull();
  });

  it("payableViews (CPM's denominator) counts only THIS brand's campaign posts; totalViews counts the display lens", async () => {
    seedBrand("brand-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt: new Date(),
        creator: { id: "creator-A", name: "A", email: "a@x", image: null },
      },
    ]);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    const post = (
      platformPostId: string,
      viewCount: number,
      campaign: { brandId: string | null } | null,
    ) => ({
      ...pp("creator-A", viewCount),
      viewCount,
      platform: "INSTAGRAM",
      platformPostId,
      connectedAccount: { userId: "creator-A", campaign },
      unifiedVideoLink: null,
    });
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      post("p1", 300, { brandId: "brand-1" }), // this brand's UGC deal
      post("p1", 0, { brandId: "brand-1" }), // same media, second provider
      post("c1", 700, null), // campaignless account
      post("x1", 1000, { brandId: null }), // personal campaign
    ]);
    mocks.prisma.payment.groupBy.mockResolvedValue([
      { creatorId: "creator-A", _sum: { amount: 30 } },
    ]);

    const body = await (await GET(req())).json();
    const a = body.creators[0];
    expect(a.totalViews).toBe(2000);
    expect(a.videoCount).toBe(3);
    expect(a.payableViews).toBe(300);
    expect(a.totalPaid).toBe(30);
    // The read carries the campaign brand so the payable half is carved here.
    const call = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(call.select.connectedAccount.select.campaign).toEqual({
      select: { brandId: true },
    });
  });

  it("a media id two members share counts for each of them", async () => {
    seedBrand("brand-1");
    mocks.prisma.brandMembership.findMany.mockResolvedValue(
      ["creator-A", "creator-B"].map((id) => ({
        creatorId: id,
        joinedAt: new Date(),
        creator: { id, name: id, email: `${id}@x`, image: null },
      })),
    );
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.platformPost.findMany.mockResolvedValue(
      ["creator-A", "creator-B"].map((userId) => ({
        ...pp(userId, 900),
        viewCount: 900,
        platform: "INSTAGRAM",
        platformPostId: "collab",
        connectedAccount: { userId, campaign: { brandId: "brand-1" } },
        unifiedVideoLink: null,
      })),
    );

    const body = await (await GET(req())).json();
    for (const c of body.creators) {
      expect(c.totalViews).toBe(900);
      expect(c.videoCount).toBe(1);
      expect(c.payableViews).toBe(900);
    }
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

    await GET(req());

    const paymentCall = mocks.prisma.payment.groupBy.mock.calls[0][0];
    expect(paymentCall.where.status.in.sort()).toEqual(["CONFIRMED", "SENT"]);
    expect(paymentCall.where.campaignId).toBeUndefined();
    expect(paymentCall.where.brandId).toBe("brand-1");
  });

  it("includes YOUTUBE in a creator's platforms in the list payload", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt: new Date(),
        creator: { id: "creator-A", name: "A", email: "a@x", image: null },
      },
    ]);
    // The connected-account select carries NO platform filter — a YouTube
    // account (disconnectedAt null) must surface exactly like IG/TikTok.
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      { userId: "creator-A", platform: "YOUTUBE", username: "alice_yt" },
      { userId: "creator-A", platform: "TIKTOK", username: "alice_tt" },
    ]);

    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.creators[0].platforms).toContain("YOUTUBE");
    expect(body.creators[0].connectedAccountCount).toBe(2);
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

    const res = await GET(req());
    const body = await res.json();
    expect(body.creators[0].platforms).toEqual(["INSTAGRAM", "TIKTOK"]);
    expect(body.creators[0].connectedAccountCount).toBe(3);
  });

  it("collapses two live rows for the same platform + handle into one chip", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-A",
        joinedAt: new Date(),
        creator: { id: "creator-A", name: "A", email: "a@x", image: null },
      },
    ]);
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      {
        id: "outstand",
        userId: "creator-A",
        platform: "INSTAGRAM",
        username: "quadtradewayz",
        platformUserId: "out-1",
        provider: "OUTSTAND",
        tokenExpiresAt: null,
        needsReauthAt: null,
      },
      {
        id: "pfm",
        userId: "creator-A",
        platform: "INSTAGRAM",
        username: "quadtradewayz",
        platformUserId: "pfm-1",
        provider: "POST_FOR_ME",
        tokenExpiresAt: null,
        needsReauthAt: null,
      },
    ]);

    const res = await GET(req());
    const body = await res.json();
    expect(body.creators[0].accounts).toHaveLength(1);
    expect(body.creators[0].connectedAccountCount).toBe(1);
    expect(body.creators[0].accounts[0]).toMatchObject({
      platform: "INSTAGRAM",
      username: "quadtradewayz",
    });
  });
});
