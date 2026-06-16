/**
 * Tests for PATCH /api/brand/posts/[id]/match
 *
 * The brand-facing "match / unmatch this video TO my campaign for payout" verb.
 * It writes the SAME excludeFromEarnings field the payout calc reads, inverted:
 *   matched:true  → excludeFromEarnings=false (counts toward payout)
 *   matched:false → excludeFromEarnings=true  (pays $0, dropped from bonus agg)
 *
 * Focus is AUTHORIZATION (no IDOR) + the match toggle + group propagation:
 *  - 401 unauthenticated
 *  - 400 invalid body (missing / non-boolean `matched`)
 *  - 404 when the post isn't found
 *  - 404 when the creator is NOT a member of the caller's brand (IDOR guard)
 *  - 404 when the post lives on a DIFFERENT brand's campaign (IDOR guard)
 *  - a brand can ONLY toggle a post scoped to ITS campaign + a member creator
 *  - 200 + excludeFromEarnings flipped the RIGHT way for match vs unmatch
 *  - cross-platform group: the flag is applied to EVERY linked post
 *  - both an OWNER (role=BRAND) and a MANAGER (team member) may toggle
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
    // Used by requireBrandSession to resolve a MANAGER's brandId
    // (deterministic findMany — see lib/brand-auth.ts requireOrgSession).
    brandTeamMember: { findMany: vi.fn() },
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { PATCH } from "@/app/api/brand/posts/[id]/match/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const CAMPAIGN_ID = "camp-1";

function params(id = "pp-1") {
  return { params: Promise.resolve({ id }) };
}
function patchReq(body: unknown, id = "pp-1") {
  return new NextRequest(`http://localhost/api/brand/posts/${id}/match`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function authedOwner() {
  // role=BRAND → requireBrandSession returns teamRole OWNER, brandId = userId.
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
}
function authedManager() {
  // A non-BRAND user resolved to BRAND_ID via a BrandTeamMember row (MANAGER).
  mocks.getServerSession.mockResolvedValue({
    user: { id: "mgr-user", role: "USER" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId: BRAND_ID, role: "MANAGER", brand: { orgType: "BRAND" } },
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  authedOwner();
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
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  // Locked group re-resolution (updateGroupUnderLock): pass-through tx,
  // row locks resolve, default standalone (no in-tx link).
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => fn(mocks.prisma),
  );
  mocks.prisma.$queryRaw.mockResolvedValue([]);
  mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue(null);
});

describe("PATCH /api/brand/posts/[id]/match — auth + IDOR", () => {
  it("returns 401 when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await PATCH(patchReq({ matched: true }), params());
    expect(res.status).toBe(401);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid body (missing matched)", async () => {
    const res = await PATCH(patchReq({ nope: 1 }), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 400 when matched is not a boolean", async () => {
    const res = await PATCH(patchReq({ matched: "yes" }), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 400 for a malformed JSON body", async () => {
    const req = new NextRequest("http://localhost/api/brand/posts/pp-1/match", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    const res = await PATCH(req, params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the post is not found", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(null);
    const res = await PATCH(patchReq({ matched: true }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the creator is NOT a member of the brand (IDOR)", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await PATCH(patchReq({ matched: false }), params());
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
    const res = await PATCH(patchReq({ matched: false }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("scopes the membership check to THIS brand + the post's creator", async () => {
    await PATCH(patchReq({ matched: true }), params());
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: BRAND_ID, creatorId: CREATOR_ID } },
      select: { id: true },
    });
  });
});

describe("PATCH /api/brand/posts/[id]/match — roles", () => {
  it("allows an OWNER (role=BRAND) to toggle", async () => {
    authedOwner();
    const res = await PATCH(patchReq({ matched: false }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalled();
  });

  it("allows a MANAGER (brand team member) to toggle", async () => {
    authedManager();
    const res = await PATCH(patchReq({ matched: false }), params());
    expect(res.status).toBe(200);
    // The manager's resolved brandId (BRAND_ID) must scope the membership check.
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: BRAND_ID, creatorId: CREATOR_ID } },
      select: { id: true },
    });
  });
});

describe("PATCH /api/brand/posts/[id]/match — mutation honors the payout field", () => {
  it("matched:true clears excludeFromEarnings (video counts toward payout)", async () => {
    const res = await PATCH(patchReq({ matched: true }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, matched: true });
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: { excludeFromEarnings: false },
    });
  });

  it("matched:false sets excludeFromEarnings (video pays $0)", async () => {
    const res = await PATCH(patchReq({ matched: false }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, matched: false });
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: { excludeFromEarnings: true },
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

    const res = await PATCH(patchReq({ matched: false }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.updatedRows).toBe(2);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1", "pp-2"] } },
      data: { excludeFromEarnings: true },
    });
  });

  it("re-matching a group includes EVERY linked post again", async () => {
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
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-1",
    });
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 2 });

    const res = await PATCH(patchReq({ matched: true }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1", "pp-2"] } },
      data: { excludeFromEarnings: false },
    });
  });

  it("the group sweep is CAMPAIGN-SCOPED: a member's personal post in a mixed group is never flipped", async () => {
    // Privacy regression (Gemini review, re-found lost Codex finding): the
    // creator moved one account to a personal campaign AFTER the matcher
    // grouped it with the campaign post. The brand's unmatch must flip ONLY
    // the campaign member — the in-tx locked re-read filters by campaignId,
    // so the personal sibling (pp-personal) never enters the sweep.
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: {
        userId: CREATOR_ID,
        campaignId: CAMPAIGN_ID,
        campaign: { brandId: BRAND_ID },
      },
      unifiedVideoLink: { unifiedVideoId: "uv-mixed" },
    });
    // Guard pre-read (unscoped) sees BOTH; the in-tx campaign-scoped re-read
    // returns only the campaign member.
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

    const res = await PATCH(patchReq({ matched: false }), params());
    expect(res.status).toBe(200);

    // The write touched ONLY the campaign post.
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: { excludeFromEarnings: true },
    });

    // And the in-tx member re-read carried the campaign scope.
    const inTxRead = mocks.prisma.unifiedVideoLink.findMany.mock.calls.at(-1);
    expect(inTxRead?.[0].where).toEqual({
      unifiedVideoId: "uv-mixed",
      platformPost: {
        connectedAccount: { campaign: { brandId: BRAND_ID } },
      },
    });
  });

  it("runs the group write inside the locked transaction (race guard)", async () => {
    const res = await PATCH(patchReq({ matched: false }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});
