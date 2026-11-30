/**
 * Tests for PATCH /api/brand/posts/[id]/unmatch
 *
 * Focus: authorization (no IDOR) + unmatch behaviour.
 *  - 401 unauthenticated
 *  - 400 invalid action
 *  - 404 when the creator isn't a member of the caller's brand (IDOR guard)
 *  - unmatch on a standalone post is a no-op success
 *  - unmatch removes the link, writes a MatchExclusion (per post owner), and
 *    dissolves the group when it drops to ≤1 members
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  txClient: {
    unifiedVideoLink: {
      delete: vi.fn(),
      count: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
    },
    matchExclusion: { upsert: vi.fn(), deleteMany: vi.fn() },
    unifiedVideo: { deleteMany: vi.fn(), create: vi.fn() },
  },
  prisma: {
    platformPost: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    unifiedVideoLink: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { PATCH } from "@/app/api/brand/posts/[id]/unmatch/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const CAMPAIGN_ID = "camp-1";

function params(id = "pp-1") {
  return { params: Promise.resolve({ id }) };
}
function patchReq(body: unknown, id = "pp-1") {
  return new NextRequest(`http://localhost/api/brand/posts/${id}/unmatch`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
function authedBrand() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  authedBrand();
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
  mocks.getOrCreateBrandCampaign.mockResolvedValue({ id: CAMPAIGN_ID });
  // $transaction runs the callback against the tx client mock.
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(mocks.txClient),
  );
  mocks.txClient.unifiedVideoLink.delete.mockResolvedValue({});
  mocks.txClient.matchExclusion.upsert.mockResolvedValue({});
  mocks.txClient.unifiedVideo.deleteMany.mockResolvedValue({ count: 1 });
  // Rematch defaults: src + target both standalone, no group members.
  mocks.txClient.unifiedVideoLink.findUnique.mockResolvedValue(null);
  mocks.txClient.unifiedVideoLink.findMany.mockResolvedValue([]);
  mocks.txClient.unifiedVideoLink.create.mockResolvedValue({});
  mocks.txClient.matchExclusion.deleteMany.mockResolvedValue({ count: 0 });
  mocks.txClient.unifiedVideo.create.mockResolvedValue({ id: "uv-new" });
});

function matchedPost() {
  mocks.prisma.platformPost.findUnique.mockResolvedValue({
    id: "pp-1",
    connectedAccount: {
      userId: CREATOR_ID,
      campaignId: CAMPAIGN_ID,
      campaign: { brandId: BRAND_ID },
    },
    unifiedVideoLink: { unifiedVideoId: "uv-1" },
  });
  mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
    { platformPostId: "pp-1" },
    { platformPostId: "pp-2" },
  ]);
}

describe("PATCH /api/brand/posts/[id]/unmatch — auth", () => {
  it("returns 401 when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await PATCH(patchReq({ action: "unmatch" }), params());
    expect(res.status).toBe(401);
  });

  it("returns 400 for an invalid action", async () => {
    matchedPost();
    const res = await PATCH(patchReq({ action: "nope" }), params());
    expect(res.status).toBe(400);
  });

  it("returns 404 when the creator is not a member of the brand (IDOR)", async () => {
    matchedPost();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await PATCH(patchReq({ action: "unmatch" }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/posts/[id]/unmatch — behaviour", () => {
  it("is a no-op success when the post is already standalone", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: {
        userId: CREATOR_ID,
        campaignId: CAMPAIGN_ID,
        campaign: { brandId: BRAND_ID },
      },
      unifiedVideoLink: null,
    });
    const res = await PATCH(patchReq({ action: "unmatch" }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.groupRemoved).toBe(false);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("removes the link, writes an exclusion for the owner, and dissolves a 2-post group", async () => {
    matchedPost();
    // After removing pp-1, only 1 link remains → dissolve.
    mocks.txClient.unifiedVideoLink.count.mockResolvedValue(1);

    const res = await PATCH(patchReq({ action: "unmatch" }), params());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.groupRemoved).toBe(true);
    expect(mocks.txClient.unifiedVideoLink.delete).toHaveBeenCalledWith({
      where: { platformPostId: "pp-1" },
    });
    // Exclusion is written under the POST OWNER's id, canonical pair order.
    expect(mocks.txClient.matchExclusion.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: {
          userId: CREATOR_ID,
          platformPostIdA: "pp-1",
          platformPostIdB: "pp-2",
        },
      }),
    );
    expect(mocks.txClient.unifiedVideo.deleteMany).toHaveBeenCalledWith({
      where: { id: "uv-1" },
    });
  });

  it("keeps the group when ≥2 members remain after unmatch", async () => {
    matchedPost();
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPostId: "pp-1" },
      { platformPostId: "pp-2" },
      { platformPostId: "pp-3" },
    ]);
    mocks.txClient.unifiedVideoLink.count.mockResolvedValue(2);

    const res = await PATCH(patchReq({ action: "unmatch" }), params());
    const body = await res.json();
    expect(body.groupRemoved).toBe(false);
    expect(mocks.txClient.unifiedVideo.deleteMany).not.toHaveBeenCalled();
  });
});

/**
 * Rematch path. The route reads PlatformPost by id several times (guard ×2,
 * then a src/tgt platform lookup). We key the mock on `where.id` and return a
 * single shaped row per post that satisfies every select used.
 */
function ppRow(
  id: string,
  over: Partial<{
    platform: string;
    userId: string;
    campaignId: string | null;
    brandId: string | null;
    unifiedVideoId: string | null;
  }> = {},
) {
  const {
    platform = "TIKTOK",
    userId = CREATOR_ID,
    campaignId = CAMPAIGN_ID,
    brandId = campaignId === null ? null : BRAND_ID,
    unifiedVideoId = null,
  } = over;
  return {
    id,
    platform,
    connectedAccount: {
      userId,
      campaignId,
      campaign: brandId === null ? null : { brandId },
    },
    unifiedVideoLink: unifiedVideoId ? { unifiedVideoId } : null,
  };
}

function rematchPosts(
  rows: Record<string, ReturnType<typeof ppRow>>,
) {
  mocks.prisma.platformPost.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) => rows[where.id] ?? null,
  );
}

describe("PATCH /api/brand/posts/[id]/unmatch — rematch group validation", () => {
  it("creates a fresh group when both posts are standalone (different platforms)", async () => {
    rematchPosts({
      "pp-1": ppRow("pp-1", { platform: "TIKTOK" }),
      "pp-2": ppRow("pp-2", { platform: "INSTAGRAM" }),
    });
    // target standalone → unifiedVideoLink.findUnique returns null for both.
    const res = await PATCH(
      patchReq({ action: "rematch", targetPostId: "pp-2" }),
      params(),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.unifiedVideoId).toBe("uv-new");
    expect(mocks.txClient.unifiedVideo.create).toHaveBeenCalled();
  });

  it("joins an existing group and clears exclusions vs EVERY group member", async () => {
    rematchPosts({
      "pp-1": ppRow("pp-1", { platform: "YOUTUBE" }),
      "pp-2": ppRow("pp-2", { platform: "INSTAGRAM" }),
    });
    // src (pp-1) standalone; target (pp-2) already in group uv-9.
    mocks.txClient.unifiedVideoLink.findUnique.mockImplementation(
      async ({ where }: { where: { platformPostId: string } }) =>
        where.platformPostId === "pp-2" ? { unifiedVideoId: "uv-9" } : null,
    );
    // Group has pp-2 (IG) + pp-3 (TikTok), same creator + campaign.
    mocks.txClient.unifiedVideoLink.findMany.mockResolvedValue([
      {
        platformPostId: "pp-2",
        platformPost: {
          platform: "INSTAGRAM",
          connectedAccount: {
            userId: CREATOR_ID,
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
      {
        platformPostId: "pp-3",
        platformPost: {
          platform: "TIKTOK",
          connectedAccount: {
            userId: CREATOR_ID,
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
    ]);

    const res = await PATCH(
      patchReq({ action: "rematch", targetPostId: "pp-2" }),
      params(),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.unifiedVideoId).toBe("uv-9");
    expect(mocks.txClient.unifiedVideoLink.create).toHaveBeenCalledWith({
      data: {
        unifiedVideoId: "uv-9",
        platformPostId: "pp-1",
        manualOverride: true,
      },
    });
    // Stale-exclusion cleanup spans src↔target AND src↔every other member.
    const call = mocks.txClient.matchExclusion.deleteMany.mock.calls[0][0];
    expect(call.where.userId).toBe(CREATOR_ID);
    const pairs = call.where.OR;
    // (pp-1,pp-2) and (pp-1,pp-3), canonical sorted order.
    expect(pairs).toContainEqual({
      platformPostIdA: "pp-1",
      platformPostIdB: "pp-2",
    });
    expect(pairs).toContainEqual({
      platformPostIdA: "pp-1",
      platformPostIdB: "pp-3",
    });
  });

  it("rejects (400) when a group member already holds src's platform", async () => {
    rematchPosts({
      "pp-1": ppRow("pp-1", { platform: "TIKTOK" }),
      "pp-2": ppRow("pp-2", { platform: "INSTAGRAM" }),
    });
    mocks.txClient.unifiedVideoLink.findUnique.mockImplementation(
      async ({ where }: { where: { platformPostId: string } }) =>
        where.platformPostId === "pp-2" ? { unifiedVideoId: "uv-9" } : null,
    );
    // Group already has a TikTok post (pp-3) — same as src (pp-1).
    mocks.txClient.unifiedVideoLink.findMany.mockResolvedValue([
      {
        platformPostId: "pp-2",
        platformPost: {
          platform: "INSTAGRAM",
          connectedAccount: {
            userId: CREATOR_ID,
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
      {
        platformPostId: "pp-3",
        platformPost: {
          platform: "TIKTOK",
          connectedAccount: {
            userId: CREATOR_ID,
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
    ]);

    const res = await PATCH(
      patchReq({ action: "rematch", targetPostId: "pp-2" }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mocks.txClient.unifiedVideoLink.create).not.toHaveBeenCalled();
  });

  it("accepts a Facebook post into a group of 3 (a video can sit on four platforms)", async () => {
    rematchPosts({
      "pp-1": ppRow("pp-1", { platform: "FACEBOOK" }),
      "pp-2": ppRow("pp-2", { platform: "INSTAGRAM" }),
    });
    mocks.txClient.unifiedVideoLink.findUnique.mockImplementation(
      async ({ where }: { where: { platformPostId: string } }) =>
        where.platformPostId === "pp-2" ? { unifiedVideoId: "uv-9" } : null,
    );
    mocks.txClient.unifiedVideoLink.findMany.mockResolvedValue([
      {
        platformPostId: "pp-2",
        platformPost: {
          platform: "INSTAGRAM",
          connectedAccount: {
            userId: CREATOR_ID,
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
      {
        platformPostId: "pp-3",
        platformPost: {
          platform: "TIKTOK",
          connectedAccount: {
            userId: CREATOR_ID,
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
      {
        platformPostId: "pp-4",
        platformPost: {
          platform: "YOUTUBE",
          connectedAccount: {
            userId: CREATOR_ID,
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
    ]);

    const res = await PATCH(
      patchReq({ action: "rematch", targetPostId: "pp-2" }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.txClient.unifiedVideoLink.create).toHaveBeenCalledTimes(1);
  });

  it("rejects (400) when joining would push the group past 4 posts", async () => {
    rematchPosts({
      "pp-1": ppRow("pp-1", { platform: "FACEBOOK" }),
      "pp-2": ppRow("pp-2", { platform: "INSTAGRAM" }),
    });
    mocks.txClient.unifiedVideoLink.findUnique.mockImplementation(
      async ({ where }: { where: { platformPostId: string } }) =>
        where.platformPostId === "pp-2" ? { unifiedVideoId: "uv-9" } : null,
    );
    mocks.txClient.unifiedVideoLink.findMany.mockResolvedValue([
      {
        platformPostId: "pp-2",
        platformPost: {
          platform: "INSTAGRAM",
          connectedAccount: {
            userId: CREATOR_ID,
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
      {
        platformPostId: "pp-3",
        platformPost: {
          platform: "TIKTOK",
          connectedAccount: {
            userId: CREATOR_ID,
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
      {
        platformPostId: "pp-4",
        platformPost: {
          platform: "YOUTUBE",
          connectedAccount: {
            userId: CREATOR_ID,
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
      {
        platformPostId: "pp-5",
        platformPost: {
          platform: "FACEBOOK",
          connectedAccount: {
            userId: CREATOR_ID,
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
    ]);

    const res = await PATCH(
      patchReq({ action: "rematch", targetPostId: "pp-2" }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mocks.txClient.unifiedVideoLink.create).not.toHaveBeenCalled();
  });

  it("rejects (400) a cross-creator group join", async () => {
    rematchPosts({
      "pp-1": ppRow("pp-1", { platform: "YOUTUBE" }),
      "pp-2": ppRow("pp-2", { platform: "INSTAGRAM" }),
    });
    mocks.txClient.unifiedVideoLink.findUnique.mockImplementation(
      async ({ where }: { where: { platformPostId: string } }) =>
        where.platformPostId === "pp-2" ? { unifiedVideoId: "uv-9" } : null,
    );
    // A group member belongs to a DIFFERENT creator.
    mocks.txClient.unifiedVideoLink.findMany.mockResolvedValue([
      {
        platformPostId: "pp-2",
        platformPost: {
          platform: "INSTAGRAM",
          connectedAccount: {
            userId: CREATOR_ID,
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
      {
        platformPostId: "pp-3",
        platformPost: {
          platform: "TIKTOK",
          connectedAccount: {
            userId: "creator-2",
            campaignId: CAMPAIGN_ID,
            campaign: { brandId: BRAND_ID },
          },
        },
      },
    ]);

    const res = await PATCH(
      patchReq({ action: "rematch", targetPostId: "pp-2" }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mocks.txClient.unifiedVideoLink.create).not.toHaveBeenCalled();
  });
});
