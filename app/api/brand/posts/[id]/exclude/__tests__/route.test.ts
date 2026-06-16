/**
 * Tests for PATCH /api/brand/posts/[id]/exclude
 *
 * Focus is AUTHORIZATION (no IDOR) + the exclude toggle:
 *  - 401 unauthenticated
 *  - 400 invalid body
 *  - 404 when the post isn't found
 *  - 404 when the creator is NOT a member of the caller's brand (IDOR guard)
 *  - 404 when the post lives on a DIFFERENT brand's campaign (IDOR guard)
 *  - 200 + excludeFromEarnings flipped for a valid brand-owned post
 *  - cross-platform group: the flag is applied to EVERY linked post
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    platformPost: { findUnique: vi.fn(), updateMany: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    unifiedVideoLink: { findMany: vi.fn(), findUnique: vi.fn() },
    // The campaign-scoped group sweep runs through updateGroupUnderLock's
    // transaction; the $transaction impl below passes THIS same mock as the
    // tx client so the updateMany assertions see the in-tx writes.
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { PATCH } from "@/app/api/brand/posts/[id]/exclude/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const CAMPAIGN_ID = "camp-1";

function params(id = "pp-1") {
  return { params: Promise.resolve({ id }) };
}
function patchReq(body: unknown, id = "pp-1") {
  return new NextRequest(`http://localhost/api/brand/posts/${id}/exclude`, {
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
  // Default: a valid standalone post owned by a member creator on this campaign.
  mocks.prisma.platformPost.findUnique.mockResolvedValue({
    id: "pp-1",
    connectedAccount: {
      userId: CREATOR_ID,
      campaignId: CAMPAIGN_ID,
      campaign: { brandId: BRAND_ID },
    },
    unifiedVideoLink: null,
  });
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
  mocks.getOrCreateBrandCampaign.mockResolvedValue({ id: CAMPAIGN_ID });
  mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 1 });
  // Locked group re-resolution (updateGroupUnderLock): pass-through tx,
  // row locks resolve, default standalone (no in-tx link).
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => fn(mocks.prisma),
  );
  mocks.prisma.$queryRaw.mockResolvedValue([]);
  mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue(null);
});

describe("PATCH /api/brand/posts/[id]/exclude — auth + IDOR", () => {
  it("returns 401 when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await PATCH(patchReq({ exclude: true }), params());
    expect(res.status).toBe(401);
  });

  it("returns 400 for an invalid body", async () => {
    const res = await PATCH(patchReq({ nope: 1 }), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the post is not found", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(null);
    const res = await PATCH(patchReq({ exclude: true }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the creator is NOT a member of the brand (IDOR)", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await PATCH(patchReq({ exclude: true }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the post lives on another brand's campaign (IDOR)", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: {
        userId: CREATOR_ID,
        campaignId: "other-camp",
        campaign: { brandId: "brand-2" },
      },
      unifiedVideoLink: null,
    });
    const res = await PATCH(patchReq({ exclude: true }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/posts/[id]/exclude — mutation", () => {
  it("excludes a valid standalone post", async () => {
    const res = await PATCH(patchReq({ exclude: true }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: { excludeFromEarnings: true },
    });
  });

  it("includes (un-excludes) a valid post", async () => {
    const res = await PATCH(patchReq({ exclude: false }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: { excludeFromEarnings: false },
    });
  });

  it("propagates the flag to EVERY post in a cross-platform group", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: {
        userId: CREATOR_ID,
        campaignId: CAMPAIGN_ID,
        campaign: { brandId: BRAND_ID },
      },
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
    });
    // Guard pre-read AND the in-tx locked re-read see the same 2-member group.
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPostId: "pp-1" },
      { platformPostId: "pp-2" },
    ]);
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-1",
    });
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 2 });

    const res = await PATCH(patchReq({ exclude: true }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.updatedRows).toBe(2);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1", "pp-2"] } },
      data: { excludeFromEarnings: true },
    });
  });

  it("the group sweep is CAMPAIGN-SCOPED: a member's personal post in a mixed group is never flipped", async () => {
    // Privacy regression (Gemini review, re-found lost Codex finding) — the
    // in-tx locked re-read filters members by campaignId, so the member's
    // personal-campaign sibling never enters the excludeFromEarnings sweep.
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: {
        userId: CREATOR_ID,
        campaignId: CAMPAIGN_ID,
        campaign: { brandId: BRAND_ID },
      },
      unifiedVideoLink: { unifiedVideoId: "uv-mixed" },
    });
    mocks.prisma.unifiedVideoLink.findMany
      .mockResolvedValueOnce([
        { platformPostId: "pp-1" },
        { platformPostId: "pp-personal" },
      ])
      .mockResolvedValueOnce([{ platformPostId: "pp-1" }]);
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-mixed",
    });
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 1 });

    const res = await PATCH(patchReq({ exclude: true }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: { excludeFromEarnings: true },
    });
    const inTxRead = mocks.prisma.unifiedVideoLink.findMany.mock.calls.at(-1);
    expect(inTxRead?.[0].where).toEqual({
      unifiedVideoId: "uv-mixed",
      platformPost: {
        connectedAccount: { campaign: { brandId: BRAND_ID } },
      },
    });
  });

  it("runs the group write inside the locked transaction (race guard)", async () => {
    const res = await PATCH(patchReq({ exclude: true }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});
