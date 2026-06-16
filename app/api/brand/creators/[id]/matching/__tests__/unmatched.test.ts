/**
 * Tests for GET /api/brand/creators/[id]/matching/unmatched — a creator's
 * orphan video posts under the brand MEMBER-VISIBILITY lens (mirror of
 * GET /api/unified-videos/unmatched).
 *
 * Covers:
 *  - 401 / 403 (no brand affiliation, COMMUNITY org) / 404 authz (foreign
 *    creator → 404, no existence leak);
 *  - the STRICT platform filter: an invalid value is a 400, never silently
 *    ignored (ignoring would widen one platform to ALL platforms — the
 *    missing-platform picker would fail open);
 *  - the Prisma where-scope: creator's accounts on THIS brand's campaign
 *    PLUS personal-campaign (brandId null) and no-campaign accounts; an
 *    account on ANOTHER brand's campaign can never match (privacy guard);
 *  - per-post `onCampaign` (false on personal posts — display-only in the
 *    shared panel);
 *  - hashStatus mapping (pending / hashed / failed) the panel displays.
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
    platformPost: { count: vi.fn(), findMany: vi.fn() },
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { GET } from "@/app/api/brand/creators/[id]/matching/unmatched/route";

function makeReq(query = ""): NextRequest {
  return new NextRequest(
    `http://localhost/api/brand/creators/${CREATOR_ID}/matching/unmatched${query}`,
  );
}

function params(id = CREATOR_ID) {
  return { params: Promise.resolve({ id }) };
}

/**
 * The campaign relation the serializer's account select returns (`campaign:
 * { brandId }`). The brand campaign belongs to BRAND_ID; any other non-null
 * campaign is a FOREIGN brand's (the privacy guard); a null campaign has no
 * relation row. The `onCampaign` flag is derived from `campaign?.brandId ===
 * brandId`, NOT from campaignId.
 */
function campaignFor(campaignId: string | null) {
  if (campaignId === null) return null;
  if (campaignId === BRAND_CAMPAIGN_ID) return { brandId: BRAND_ID };
  return { brandId: "brand-2" };
}

function postRow(
  id: string,
  hash: { hashValue: string; hashFailed: boolean } | null,
  campaignId: string | null = BRAND_CAMPAIGN_ID,
) {
  return {
    id,
    // Platform-EXTERNAL id + sync-time permalink — the serializer must pass
    // BOTH through for the panel's thumbnail click-throughs.
    platformPostId: `ext-${id}`,
    permalinkUrl: "https://www.instagram.com/reel/DAbCd123xYz/",
    platform: "INSTAGRAM",
    caption: "cap",
    mediaUrl: null,
    viewCount: 10,
    likeCount: 1,
    commentCount: 0,
    postedAt: new Date("2026-01-01T00:00:00Z"),
    connectedAccount: {
      username: "ig_user",
      platform: "INSTAGRAM",
      campaignId,
      campaign: campaignFor(campaignId),
    },
    hash,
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
  mocks.prisma.platformPost.count.mockResolvedValue(0);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
});

describe("GET .../matching/unmatched — authz", () => {
  it("returns 401 when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET(makeReq(), params());
    expect(res.status).toBe(401);
  });

  it("returns 403 for a signed-in user with no brand affiliation", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "rando", role: "CREATOR" },
    });
    const res = await GET(makeReq(), params());
    expect(res.status).toBe(403);
  });

  it("returns 403 for a COMMUNITY org (metrics-only — no match access)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await GET(makeReq(), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the creator is not a member of the caller's brand", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await GET(makeReq(), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET .../matching/unmatched — platform filter", () => {
  it("rejects an invalid platform with 400 (fails closed)", async () => {
    // FACEBOOK used to be the invalid example here — it is now matchable,
    // so the fail-closed pin uses a value outside the Platform enum.
    const res = await GET(makeReq("?platform=MYSPACE"), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("applies a valid platform filter (case-insensitive)", async () => {
    const res = await GET(makeReq("?platform=youtube"), params());
    expect(res.status).toBe(200);
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.platform).toBe("YOUTUBE");
  });

  it("accepts platform=FACEBOOK (INVERTED PIN — FB is matchable now)", async () => {
    // This exact query used to be the 400 fail-closed example; the Facebook
    // placeholder picker now depends on it filtering like any platform.
    const res = await GET(makeReq("?platform=FACEBOOK"), params());
    expect(res.status).toBe(200);
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.platform).toBe("FACEBOOK");
  });

  it("omits the platform clause when no filter is given", async () => {
    await GET(makeReq(), params());
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.platform).toBeUndefined();
  });
});

describe("GET .../matching/unmatched — scope + payload", () => {
  it("scopes to the creator's VISIBLE accounts (campaign + personal), video types, unlinked", async () => {
    await GET(makeReq(), params());
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({
      connectedAccount: {
        userId: CREATOR_ID,
        // No clause can match an account on ANOTHER brand's campaign
        // (non-null foreign brandId) — the privacy guard is structural.
        OR: VISIBLE_ACCOUNT_OR,
      },
      mediaType: { in: ["VIDEO", "REELS", "REEL"] },
      unifiedVideoLink: null,
    });
  });

  it("flags onCampaign per post: true on the brand campaign, false on personal", async () => {
    mocks.prisma.platformPost.count.mockResolvedValue(2);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      postRow("p-brand", null),
      postRow("p-personal", null, null),
    ]);
    const res = await GET(makeReq(), params());
    const body = await res.json();
    expect(
      body.items.map((i: { id: string; onCampaign: boolean }) => [
        i.id,
        i.onCampaign,
      ]),
    ).toEqual([
      ["p-brand", true],
      ["p-personal", false],
    ]);
  });

  it("maps hashStatus: no hash row → pending, hashFailed → failed, else hashed", async () => {
    mocks.prisma.platformPost.count.mockResolvedValue(3);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      postRow("p-none", null),
      postRow("p-fail", { hashValue: "x", hashFailed: true }),
      postRow("p-ok", { hashValue: "x", hashFailed: false }),
    ]);
    const res = await GET(makeReq(), params());
    const body = await res.json();
    expect(body.items.map((i: { hashStatus: string }) => i.hashStatus)).toEqual(
      ["pending", "failed", "hashed"],
    );
  });

  it("returns the panel's item shape", async () => {
    mocks.prisma.platformPost.count.mockResolvedValue(1);
    mocks.prisma.platformPost.findMany.mockResolvedValue([postRow("p-1", null)]);
    const res = await GET(makeReq(), params());
    const body = await res.json();
    expect(body.items[0]).toEqual(
      expect.objectContaining({
        id: "p-1",
        // The platform's own id + canonical URL ride alongside the ROW id —
        // the panel's thumbnail click-throughs need them.
        externalPostId: "ext-p-1",
        permalinkUrl: "https://www.instagram.com/reel/DAbCd123xYz/",
        platform: "INSTAGRAM",
        username: "ig_user",
        caption: "cap",
        viewCount: 10,
        hashStatus: "pending",
      }),
    );
    expect(body.total).toBe(1);
  });
});

describe("GET .../matching/unmatched — pay-cycle window", () => {
  const START = "2026-05-01T00:00:00.000Z";
  const END = "2026-06-01T00:00:00.000Z";

  it("windows the list to postedAt (gte start, lt end) alongside the scope", async () => {
    await GET(makeReq(`?start=${START}&end=${END}&limit=100`), params());
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({
      connectedAccount: {
        userId: CREATOR_ID,
        OR: VISIBLE_ACCOUNT_OR,
      },
      mediaType: { in: ["VIDEO", "REELS", "REEL"] },
      unifiedVideoLink: null,
      // Inclusive start, EXCLUSIVE end — the pay-cycle boundary contract.
      postedAt: { gte: new Date(START), lt: new Date(END) },
    });
  });

  it("composes with the platform filter (the windowed placeholder picker)", async () => {
    await GET(
      makeReq(`?start=${START}&end=${END}&platform=FACEBOOK&limit=100`),
      params(),
    );
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.platform).toBe("FACEBOOK");
    expect(arg.where.postedAt).toEqual({
      gte: new Date(START),
      lt: new Date(END),
    });
  });

  it("rejects an unparseable end date with 400 (never fails open)", async () => {
    const res = await GET(makeReq("?end=garbage"), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("omits the postedAt clause entirely when no window is given", async () => {
    await GET(makeReq(), params());
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.postedAt).toBeUndefined();
  });
});
