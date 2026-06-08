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
    unifiedVideoLink: { delete: vi.fn(), count: vi.fn() },
    matchExclusion: { upsert: vi.fn() },
    unifiedVideo: { deleteMany: vi.fn() },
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
});

function matchedPost() {
  mocks.prisma.platformPost.findUnique.mockResolvedValue({
    id: "pp-1",
    connectedAccount: { userId: CREATOR_ID, campaignId: CAMPAIGN_ID },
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
      connectedAccount: { userId: CREATOR_ID, campaignId: CAMPAIGN_ID },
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
