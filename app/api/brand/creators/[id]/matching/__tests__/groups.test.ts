/**
 * Tests for GET /api/brand/creators/[id]/matching — a creator's UnifiedVideo
 * groups under the brand MEMBER-VISIBILITY lens (mirror of
 * GET /api/unified-videos).
 *
 * Covers:
 *  - 401 unauthenticated / 403 no brand affiliation / 403 COMMUNITY org
 *    (metrics-only orgs can never read creator matches) / 404 foreign
 *    creator (a brand can never read another brand's creator — no
 *    existence leak);
 *  - the Prisma where-scope: groups OWNED by the creator where EVERY post is
 *    on a VISIBLE account — this brand's campaign, a personal campaign
 *    (brandId null), or no campaign (`some` + `every` — fail closed on any
 *    group touching ANOTHER brand), plus the serialization-time skip of any
 *    group that still carries a foreign-brand link;
 *  - per-post `onCampaign` (false for personal/no-campaign posts — the
 *    shared panel renders those display-only);
 *  - the response shape the shared ManualMatchPanel consumes: items with
 *    platformPosts (linkId, platform, username, views, postedAt) + aggregates;
 *  - pagination clamping (limit is capped at 50).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const BRAND_CAMPAIGN_ID = "brand-camp-1";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    brandTeamMember: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    unifiedVideo: { count: vi.fn(), findMany: vi.fn() },
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { GET } from "@/app/api/brand/creators/[id]/matching/route";

function makeReq(query = ""): NextRequest {
  return new NextRequest(
    `http://localhost/api/brand/creators/${CREATOR_ID}/matching${query}`,
  );
}

function params(id = CREATOR_ID) {
  return { params: Promise.resolve({ id }) };
}

/**
 * A campaign's brandId as the serializer's account select would return it.
 * The brand campaign belongs to BRAND_ID; any other non-null campaign is a
 * FOREIGN brand's by default (override with `personal` semantics below).
 */
function campaignFor(campaignId: string | null, personal = false) {
  if (campaignId === null) return null;
  if (campaignId === BRAND_CAMPAIGN_ID) return { brandId: BRAND_ID };
  return { brandId: personal ? null : "brand-2" };
}

/** One full UnifiedVideo row as Prisma would return it (2-post group). */
function uvRow(
  over: Partial<{
    id: string;
    /** Per-link campaignId override: [igCampaignId, ttCampaignId]. */
    campaignIds: (string | null)[];
    /** Non-brand campaigns are PERSONAL (brandId null) instead of foreign. */
    personal: boolean;
  }> = {},
) {
  const [igCampaign, ttCampaign] = over.campaignIds ?? [
    BRAND_CAMPAIGN_ID,
    BRAND_CAMPAIGN_ID,
  ];
  const personal = over.personal ?? false;
  return {
    id: over.id ?? "uv-1",
    label: null,
    videoId: null,
    createdAt: new Date("2026-01-02T00:00:00Z"),
    links: [
      {
        id: "lk-ig",
        manualOverride: false,
        platformPost: {
          id: "pp-ig",
          // Platform-EXTERNAL id + sync-time permalink — the serializer must
          // pass BOTH through for the panel's thumbnail click-throughs.
          platformPostId: "18354684430209500",
          permalinkUrl: "https://www.instagram.com/reel/DAbCd123xYz/",
          platform: "INSTAGRAM",
          caption: "hello",
          mediaUrl: "https://cdn/x.jpg",
          viewCount: 100,
          likeCount: 5,
          commentCount: 2,
          postedAt: new Date("2026-01-01T00:00:00Z"),
          connectedAccount: {
            username: "ig_user",
            platform: "INSTAGRAM",
            campaignId: igCampaign,
            campaign: campaignFor(igCampaign, personal),
          },
        },
      },
      {
        id: "lk-tt",
        manualOverride: true,
        platformPost: {
          id: "pp-tt",
          platformPostId: "7300000001",
          permalinkUrl: null,
          platform: "TIKTOK",
          caption: "hello",
          mediaUrl: null,
          viewCount: 250,
          likeCount: 9,
          commentCount: 1,
          postedAt: new Date("2026-01-01T00:05:00Z"),
          connectedAccount: {
            username: "tt_user",
            platform: "TIKTOK",
            campaignId: ttCampaign,
            campaign: campaignFor(ttCampaign, personal),
          },
        },
      },
    ],
  };
}

/** The widened member-visibility account scope the where-clause must pin. */
const VISIBLE_ACCOUNT_OR = [
  { campaign: { brandId: BRAND_ID } },
  { campaignId: null },
  { campaign: { brandId: null } },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
  mocks.getOrCreateBrandCampaign.mockResolvedValue({ id: BRAND_CAMPAIGN_ID });
  mocks.prisma.unifiedVideo.count.mockResolvedValue(1);
  mocks.prisma.unifiedVideo.findMany.mockResolvedValue([uvRow()]);
});

describe("GET /api/brand/creators/[id]/matching — authz", () => {
  it("returns 401 when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET(makeReq(), params());
    expect(res.status).toBe(401);
  });

  it("returns 403 for a signed-in user with no brand affiliation", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "rando", role: "CREATOR" },
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
    const res = await GET(makeReq(), params());
    expect(res.status).toBe(403);
  });

  it("returns 403 for a COMMUNITY org (metrics-only — no match access)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await GET(makeReq(), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.unifiedVideo.findMany).not.toHaveBeenCalled();
    // Rejected BEFORE any creator/membership lookup — no probing signal.
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the creator is not a member of the caller's brand", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await GET(makeReq(), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.unifiedVideo.findMany).not.toHaveBeenCalled();
  });

  it("checks membership against the CALLER's brand id", async () => {
    await GET(makeReq(), params());
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: {
        brandId_creatorId: { brandId: BRAND_ID, creatorId: CREATOR_ID },
      },
      select: { id: true },
    });
  });
});

describe("GET /api/brand/creators/[id]/matching — scope + payload", () => {
  it("scopes groups to the creator AND requires EVERY link on a VISIBLE account", async () => {
    await GET(makeReq(), params());
    const onVisibleAccount = {
      platformPost: {
        connectedAccount: { OR: VISIBLE_ACCOUNT_OR },
      },
    };
    const arg = mocks.prisma.unifiedVideo.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({
      userId: CREATOR_ID,
      links: {
        // `some`: at least one member on a visible account; `every`: fail
        // closed — a group touching ANOTHER brand's campaign is excluded
        // (no clause of the OR can match a non-null foreign brandId).
        some: onVisibleAccount,
        every: onVisibleAccount,
      },
    });
  });

  it("SKIPS a group whose links span ANOTHER BRAND's campaign (fail closed)", async () => {
    // Even if the DB filter were bypassed (e.g. a stale mock of reality),
    // the serializer must never emit a group carrying a foreign-brand link.
    mocks.prisma.unifiedVideo.findMany.mockResolvedValue([
      uvRow({
        id: "uv-mixed",
        campaignIds: [BRAND_CAMPAIGN_ID, "other-campaign"],
      }),
      uvRow({ id: "uv-clean" }),
    ]);
    const res = await GET(makeReq(), params());
    const body = await res.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0].id).toBe("uv-clean");
    // The foreign post never appears anywhere in the payload.
    expect(JSON.stringify(body)).not.toContain("uv-mixed");
  });

  it("RENDERS a group with a NULL-campaign link (member visibility — INVERTED PIN)", async () => {
    // This exact fixture used to be the fail-closed example; unattached
    // accounts are now part of the member-visibility scope, display-only.
    mocks.prisma.unifiedVideo.findMany.mockResolvedValue([
      uvRow({ id: "uv-null", campaignIds: [BRAND_CAMPAIGN_ID, null] }),
    ]);
    const res = await GET(makeReq(), params());
    const body = await res.json();
    expect(body.items).toHaveLength(1);
    expect(
      body.items[0].platformPosts.map((p: { onCampaign: boolean }) => p.onCampaign),
    ).toEqual([true, false]);
  });

  it("RENDERS a fully PERSONAL-campaign group with every post onCampaign: false", async () => {
    mocks.prisma.unifiedVideo.findMany.mockResolvedValue([
      uvRow({
        id: "uv-personal",
        campaignIds: ["personal-camp", "personal-camp"],
        personal: true,
      }),
    ]);
    const res = await GET(makeReq(), params());
    const body = await res.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0].platformPosts).toHaveLength(2);
    expect(
      body.items[0].platformPosts.every(
        (p: { onCampaign: boolean }) => p.onCampaign === false,
      ),
    ).toBe(true);
  });

  it("RENDERS a group spanning brand-campaign + personal accounts COMPLETELY", async () => {
    // The member-visibility headline case: the same video on the member's
    // brand-campaign IG and personal-campaign TikTok renders ALL versions.
    mocks.prisma.unifiedVideo.findMany.mockResolvedValue([
      uvRow({
        id: "uv-span",
        campaignIds: [BRAND_CAMPAIGN_ID, "personal-camp"],
        personal: true,
      }),
    ]);
    const res = await GET(makeReq(), params());
    const body = await res.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0].platformPosts).toHaveLength(2);
    expect(
      body.items[0].platformPosts.map(
        (p: { platformPostId: string; onCampaign: boolean }) => [
          p.platformPostId,
          p.onCampaign,
        ],
      ),
    ).toEqual([
      ["pp-ig", true],
      ["pp-tt", false],
    ]);
  });

  it("SKIPS a group spanning brand-campaign + ANOTHER brand's accounts (privacy)", async () => {
    mocks.prisma.unifiedVideo.findMany.mockResolvedValue([
      uvRow({
        id: "uv-foreign",
        campaignIds: [BRAND_CAMPAIGN_ID, "other-brand-camp"],
        personal: false,
      }),
    ]);
    const res = await GET(makeReq(), params());
    const body = await res.json();
    expect(body.items).toHaveLength(0);
    expect(JSON.stringify(body)).not.toContain("uv-foreign");
  });

  it("returns the match-panel item shape with per-post stats and aggregates", async () => {
    const res = await GET(makeReq(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total).toBe(1);
    expect(body.items).toHaveLength(1);
    const item = body.items[0];
    expect(item.id).toBe("uv-1");
    expect(item.platformPosts).toEqual([
      expect.objectContaining({
        linkId: "lk-ig",
        // `platformPostId` is the DB ROW id (the heal/irrelevant endpoints
        // key on it); the platform's own id rides on `externalPostId` and the
        // sync-time canonical URL on `permalinkUrl` (thumbnail click-through).
        platformPostId: "pp-ig",
        externalPostId: "18354684430209500",
        permalinkUrl: "https://www.instagram.com/reel/DAbCd123xYz/",
        platform: "INSTAGRAM",
        username: "ig_user",
        viewCount: 100,
        manualOverride: false,
        onCampaign: true,
      }),
      expect.objectContaining({
        linkId: "lk-tt",
        platformPostId: "pp-tt",
        externalPostId: "7300000001",
        permalinkUrl: null,
        platform: "TIKTOK",
        username: "tt_user",
        viewCount: 250,
        manualOverride: true,
        onCampaign: true,
      }),
    ]);
    // Best platform per count, never the sum (owner 2026-11-03).
    expect(item.aggregated).toEqual({
      totalViews: 250,
      totalLikes: 9,
      totalComments: 2,
      platformCount: 2,
      postCount: 2,
    });
  });

  it("caps limit at 50 and floors page at 1", async () => {
    await GET(makeReq("?limit=500&page=0"), params());
    const arg = mocks.prisma.unifiedVideo.findMany.mock.calls[0][0];
    expect(arg.take).toBe(50);
    expect(arg.skip).toBe(0);
  });
});

describe("GET /api/brand/creators/[id]/matching — pay-cycle window", () => {
  const START = "2026-05-01T00:00:00.000Z";
  const END = "2026-06-01T00:00:00.000Z";

  it("windows the `some` scope to postedAt while `every` stays unwindowed", async () => {
    await GET(makeReq(`?start=${START}&end=${END}&limit=50`), params());
    const arg = mocks.prisma.unifiedVideo.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({
      userId: CREATOR_ID,
      links: {
        // In the window: at least one member posted inside [start, end) on
        // a VISIBLE account — gte start (inclusive), lt end (EXCLUSIVE,
        // the pay-cycle boundary contract).
        some: {
          platformPost: {
            connectedAccount: { OR: VISIBLE_ACCOUNT_OR },
            postedAt: { gte: new Date(START), lt: new Date(END) },
          },
        },
        // The fail-closed visibility scope is NOT windowed — a group may
        // legitimately carry members outside the window (it still renders
        // whole), but never members on another brand's campaign.
        every: {
          platformPost: {
            connectedAccount: { OR: VISIBLE_ACCOUNT_OR },
          },
        },
      },
    });
  });

  it("rejects an unparseable start date with 400 (never fails open)", async () => {
    const res = await GET(makeReq("?start=not-a-date"), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.unifiedVideo.findMany).not.toHaveBeenCalled();
  });

  it("rejects end <= start with 400", async () => {
    const res = await GET(makeReq(`?start=${END}&end=${START}`), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.unifiedVideo.findMany).not.toHaveBeenCalled();
  });
});
