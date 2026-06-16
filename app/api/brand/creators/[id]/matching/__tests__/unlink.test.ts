/**
 * Tests for DELETE /api/brand/creators/[id]/matching/[groupId]/link/[linkId]
 * — brand removes one post from a creator's group (mirror of
 * DELETE /api/unified-videos/[id]/link/[linkId] with BRAND authz).
 *
 * Authz focus:
 *  - 401 unauthenticated; 403 COMMUNITY org (metrics-only); 404 foreign
 *    creator (cross-brand IDOR), foreign group (another creator's),
 *    cross-campaign group (fail closed);
 *
 * Behaviour focus (the match/unmatch round-trip semantics):
 *  - the removed post gets a MatchExclusion vs EVERY remaining member, in
 *    canonical pair order, recorded under the CREATOR's userId — the id the
 *    per-creator auto-matcher honors, so the brand's unmatch decision is
 *    permanent against re-linking;
 *  - the group's links are re-counted INSIDE the transaction and the group
 *    dissolves when ≤1 remain (groupRemoved: true);
 *  - a 3-post group survives a single unmatch (groupRemoved: false).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const BRAND_CAMPAIGN_ID = "brand-camp-1";
const GROUP_ID = "uv-1";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    $queryRaw: vi.fn(),
    user: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    unifiedVideo: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
  txClient: {
    unifiedVideoLink: { delete: vi.fn(), count: vi.fn() },
    matchExclusion: { upsert: vi.fn() },
    unifiedVideo: { deleteMany: vi.fn() },
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { DELETE } from "@/app/api/brand/creators/[id]/matching/[groupId]/link/[linkId]/route";

function makeReq(): NextRequest {
  return new NextRequest(
    `http://localhost/api/brand/creators/${CREATOR_ID}/matching/${GROUP_ID}/link/lk-ig`,
    { method: "DELETE" },
  );
}

function params(linkId = "lk-ig", id = CREATOR_ID, groupId = GROUP_ID) {
  return { params: Promise.resolve({ id, groupId, linkId }) };
}

/**
 * The campaign relation the route now reads (`connectedAccount.campaign.
 * brandId`), derived from the fixture's campaignId. The brand campaign belongs
 * to BRAND_ID; any other non-null campaign is a FOREIGN brand's (a member on
 * it fails the group's every-on-brand check → 404).
 */
function campaignFor(campaignId: string | null) {
  if (campaignId === null) return null;
  if (campaignId === BRAND_CAMPAIGN_ID) return { brandId: BRAND_ID };
  return { brandId: "brand-2" };
}

function groupRow(
  over: Partial<{
    userId: string;
    members: { linkId: string; postId: string; campaignId: string | null }[];
  }> = {},
) {
  const members = over.members ?? [
    { linkId: "lk-ig", postId: "pp-ig", campaignId: BRAND_CAMPAIGN_ID },
    { linkId: "lk-tt", postId: "pp-tt", campaignId: BRAND_CAMPAIGN_ID },
  ];
  return {
    id: GROUP_ID,
    userId: over.userId ?? CREATOR_ID,
    links: members.map((m) => ({
      id: m.linkId,
      platformPostId: m.postId,
      platformPost: {
        connectedAccount: {
          campaignId: m.campaignId,
          campaign: campaignFor(m.campaignId),
        },
      },
    })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
  mocks.prisma.$queryRaw.mockResolvedValue([]);
  mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
  mocks.getOrCreateBrandCampaign.mockResolvedValue({ id: BRAND_CAMPAIGN_ID });
  mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(groupRow());
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(mocks.txClient),
  );
  mocks.txClient.unifiedVideoLink.delete.mockResolvedValue({});
  mocks.txClient.unifiedVideoLink.count.mockResolvedValue(1);
  mocks.txClient.matchExclusion.upsert.mockResolvedValue({});
  mocks.txClient.unifiedVideo.deleteMany.mockResolvedValue({ count: 1 });
});

describe("DELETE .../matching/[groupId]/link/[linkId] — authz", () => {
  it("returns 401 when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await DELETE(makeReq(), params());
    expect(res.status).toBe(401);
  });

  it("returns 403 for a COMMUNITY org (metrics-only — no match access)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await DELETE(makeReq(), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns 404 when the creator is not a member of the caller's brand (IDOR)", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await DELETE(makeReq(), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns 404 when the group belongs to a DIFFERENT creator", async () => {
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(
      groupRow({ userId: "creator-2" }),
    );
    const res = await DELETE(makeReq(), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns 404 when a group member is NOT on the brand's campaign (fail closed)", async () => {
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(
      groupRow({
        members: [
          { linkId: "lk-ig", postId: "pp-ig", campaignId: "other-campaign" },
          { linkId: "lk-tt", postId: "pp-tt", campaignId: BRAND_CAMPAIGN_ID },
        ],
      }),
    );
    const res = await DELETE(makeReq(), params());
    expect(res.status).toBe(404);
  });

  it("returns 404 for an unknown link id", async () => {
    const res = await DELETE(makeReq(), params("lk-nope"));
    expect(res.status).toBe(404);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("DELETE .../matching/[groupId]/link/[linkId] — behaviour", () => {
  it("removes the link, writes a creator-owned exclusion, dissolves a 2-post group", async () => {
    mocks.txClient.unifiedVideoLink.count.mockResolvedValue(1);
    const res = await DELETE(makeReq(), params());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ deleted: true, groupRemoved: true });
    expect(mocks.txClient.unifiedVideoLink.delete).toHaveBeenCalledWith({
      where: { id: "lk-ig" },
    });
    // The exclusion is recorded under the CREATOR's userId (the group owner)
    // in canonical sorted pair order — the per-creator auto-matcher honors
    // exactly this row, so the unmatch is permanent against re-linking.
    expect(mocks.txClient.matchExclusion.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: {
          userId: CREATOR_ID,
          platformPostIdA: "pp-ig",
          platformPostIdB: "pp-tt",
        },
      }),
    );
    expect(mocks.txClient.unifiedVideo.deleteMany).toHaveBeenCalledWith({
      where: { id: GROUP_ID },
    });
  });

  it("writes an exclusion vs EVERY remaining member of a 3-post group and keeps it", async () => {
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(
      groupRow({
        members: [
          { linkId: "lk-ig", postId: "pp-ig", campaignId: BRAND_CAMPAIGN_ID },
          { linkId: "lk-tt", postId: "pp-tt", campaignId: BRAND_CAMPAIGN_ID },
          { linkId: "lk-yt", postId: "pp-yt", campaignId: BRAND_CAMPAIGN_ID },
        ],
      }),
    );
    // After removing one of three, two remain → no dissolution.
    mocks.txClient.unifiedVideoLink.count.mockResolvedValue(2);

    const res = await DELETE(makeReq(), params());
    const body = await res.json();

    expect(body).toEqual({ deleted: true, groupRemoved: false });
    // One exclusion per remaining member (pp-tt and pp-yt), creator-owned.
    const creates = mocks.txClient.matchExclusion.upsert.mock.calls.map(
      (c) => c[0].create,
    );
    expect(creates).toContainEqual({
      userId: CREATOR_ID,
      platformPostIdA: "pp-ig",
      platformPostIdB: "pp-tt",
    });
    expect(creates).toContainEqual({
      userId: CREATOR_ID,
      platformPostIdA: "pp-ig",
      platformPostIdB: "pp-yt",
    });
    expect(mocks.txClient.unifiedVideo.deleteMany).not.toHaveBeenCalled();
  });

  it("tolerates a concurrent delete of the same link (P2025) and still dissolves", async () => {
    mocks.txClient.unifiedVideoLink.delete.mockRejectedValue(
      Object.assign(new Error("not found"), { code: "P2025" }),
    );
    mocks.txClient.unifiedVideoLink.count.mockResolvedValue(1);
    const res = await DELETE(makeReq(), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.groupRemoved).toBe(true);
  });
});
