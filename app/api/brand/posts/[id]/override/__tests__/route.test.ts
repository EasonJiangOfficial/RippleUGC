/**
 * Tests for PATCH /api/brand/posts/[id]/override
 *
 * The brand's per-video custom pay amount (click-to-edit on the creator
 * ledger). Writes PlatformPost.manualEarningsOverride — the SAME column the
 * creator-side PATCH /api/finances/post-payment writes and the canonical pay
 * engine (lib/pay-aggregate / lib/video-earnings / lib/pay-cycle-service)
 * already honors, so no new pay math exists to test here; the engine's own
 * suites pin how an override flows into totals.
 *
 * Focus is AUTHORIZATION (no IDOR) + validation + group propagation:
 *  - 401 unauthenticated
 *  - 403 CREATOR session (brand-only; the creator has their own route)
 *  - 403 COMMUNITY org (re-verified from the DB, not the JWT)
 *  - 404 post not found / creator not a member / post on ANOTHER brand's
 *    campaign / post on the creator's PERSONAL campaign (the widened ledger
 *    DISPLAYS personal rows but they are never payable or editable)
 *  - body validation: missing key, negative, non-number, Infinity, bad JSON
 *  - set: writes the rounded-to-cents amount to EVERY group member
 *  - clear (null): nulls the column on every group member
 *  - the write runs through the locked group re-resolution (race guard)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    platformPost: { findUnique: vi.fn(), updateMany: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    unifiedVideoLink: { findMany: vi.fn(), findUnique: vi.fn() },
    // The locked membership re-resolution runs in a transaction whose tx
    // client is THIS same mock (the $transaction impl below passes it
    // through), so the updateMany assertions see the in-tx writes.
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    brandTeamMember: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { PATCH } from "@/app/api/brand/posts/[id]/override/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const CAMPAIGN_ID = "camp-1";

function params(id = "pp-1") {
  return { params: Promise.resolve({ id }) };
}
function req(body: unknown, id = "pp-1") {
  return new NextRequest(`http://localhost/api/brand/posts/${id}/override`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function authedOwner() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  authedOwner();
  mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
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
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(mocks.prisma),
  );
  mocks.prisma.$queryRaw.mockResolvedValue([{ id: "pp-1" }]);
  mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue(null);
});

describe("PATCH /api/brand/posts/[id]/override — auth + IDOR", () => {
  it("returns 401 when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await PATCH(req({ override: 50 }), params());
    expect(res.status).toBe(401);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 403 for a CREATOR session — the brand override is brand-only", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: CREATOR_ID, role: "CREATOR" },
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
    const res = await PATCH(req({ override: 50 }), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 403 for a COMMUNITY org (re-verified from the DB)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await PATCH(req({ override: 50 }), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the post is not found", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(null);
    const res = await PATCH(req({ override: 50 }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the creator is NOT a member of the brand (foreign brand probing)", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await PATCH(req({ override: 50 }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the post lives on ANOTHER brand's campaign (IDOR)", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: {
        userId: CREATOR_ID,
        campaignId: "other-camp",
        campaign: { brandId: "brand-2" },
      },
      unifiedVideoLink: null,
    });
    const res = await PATCH(req({ override: 50 }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 for a post on the member's PERSONAL campaign (visible but never editable)", async () => {
    // The widened ledger DISPLAYS personal-campaign rows, but pay stays
    // campaign-scoped: a null campaignId can never equal the brand's
    // campaign id, so the guard 404s exactly like a foreign post.
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: {
        userId: CREATOR_ID,
        campaignId: null,
        campaign: null,
      },
      unifiedVideoLink: null,
    });
    const res = await PATCH(req({ override: 50 }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/posts/[id]/override — validation", () => {
  it("400 on a missing override key", async () => {
    const res = await PATCH(req({}), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("400 on a negative amount", async () => {
    const res = await PATCH(req({ override: -1 }), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("400 on a non-number", async () => {
    const res = await PATCH(req({ override: "50" }), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("400 on a non-finite number", async () => {
    const res = await PATCH(req('{"override": 1e999}'), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("400 on a malformed JSON body", async () => {
    const res = await PATCH(req("{nope"), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/posts/[id]/override — set / clear", () => {
  it("sets the override on the standalone post (rounded to whole cents)", async () => {
    const res = await PATCH(req({ override: 12.345 }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    // 12.345 → 12.35 (2dp currency contract; column is Decimal(12,2)).
    expect(body).toEqual({ success: true, override: 12.35, updatedRows: 1 });
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: { manualEarningsOverride: 12.35 },
    });
  });

  it("accepts 0 as a valid custom amount (pays the video nothing)", async () => {
    const res = await PATCH(req({ override: 0 }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: { manualEarningsOverride: 0 },
    });
  });

  it("clears the override with null (reset to standard)", async () => {
    const res = await PATCH(req({ override: null }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true, override: null, updatedRows: 1 });
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: { manualEarningsOverride: null },
    });
  });

  it("round-trip: set then clear leaves the column null on the same scope", async () => {
    await PATCH(req({ override: 75 }), params());
    await PATCH(req({ override: null }), params());
    const calls = mocks.prisma.platformPost.updateMany.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0].data).toEqual({ manualEarningsOverride: 75 });
    expect(calls[1][0].data).toEqual({ manualEarningsOverride: null });
    expect(calls[0][0].where).toEqual(calls[1][0].where);
  });

  it("propagates the override to EVERY post in a cross-platform group", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: {
        userId: CREATOR_ID,
        campaignId: CAMPAIGN_ID,
        campaign: { brandId: BRAND_ID },
      },
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
    });
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-1",
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPostId: "pp-1" },
      { platformPostId: "pp-2" },
    ]);
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 2 });

    const res = await PATCH(req({ override: 99 }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.updatedRows).toBe(2);
    const arg = mocks.prisma.platformPost.updateMany.mock.calls[0][0];
    expect(arg.where.id).toEqual({ in: ["pp-1", "pp-2"] });
    expect(arg.data).toEqual({ manualEarningsOverride: 99 });
  });

  it("scopes the in-tx member sweep to THIS brand's campaign (no cross-brand writes)", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: {
        userId: CREATOR_ID,
        campaignId: CAMPAIGN_ID,
        campaign: { brandId: BRAND_ID },
      },
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
    });
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-1",
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPostId: "pp-1" },
    ]);
    await PATCH(req({ override: 10 }), params());
    // The locked membership re-read must pin the campaign — a corrupt
    // cross-campaign group can never let one brand write another's posts.
    const txWhere = mocks.prisma.unifiedVideoLink.findMany.mock.calls.at(-1)![0]
      .where;
    expect(txWhere).toMatchObject({
      unifiedVideoId: "uv-1",
      platformPost: {
        connectedAccount: { campaign: { brandId: BRAND_ID } },
      },
    });
  });

  it("runs the write inside the locked transaction (race guard)", async () => {
    await PATCH(req({ override: 10 }), params());
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    // Both row locks ran under the tx: the post row lock at minimum.
    expect(mocks.prisma.$queryRaw).toHaveBeenCalled();
  });

  it("allows a MANAGER (brand team member) to set an override", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "mgr-user", role: "USER" },
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { brandId: BRAND_ID, role: "MANAGER", brand: { orgType: "BRAND" } },
    ]);
    const res = await PATCH(req({ override: 33 }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: BRAND_ID, creatorId: CREATOR_ID } },
      select: { id: true },
    });
  });
});
