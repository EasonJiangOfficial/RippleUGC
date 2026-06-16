/**
 * Tests for POST/DELETE /api/brand/posts/[id]/irrelevant
 *
 * The brand-facing "Mark Irrelevant" verb — STRONGER than the sibling /match +
 * /exclude toggles: it writes markedIrrelevantAt/markedIrrelevantBy, which the
 * payout calc AND every brand statistic reader honor (the post is disowned).
 *
 * Focus is AUTHORIZATION (no IDOR) + idempotency + undo + group propagation:
 *  - 401 unauthenticated (both verbs)
 *  - 403 for a COMMUNITY org (re-verified from the DB, not the JWT)
 *  - 404 when the post isn't found
 *  - 404 when the creator is NOT a member of the caller's brand (IDOR guard)
 *  - 404 when the post lives on a DIFFERENT brand's campaign (IDOR guard)
 *  - POST stamps markedIrrelevantAt + markedIrrelevantBy ONLY on still-null
 *    rows (idempotent re-POST preserves the original audit stamp)
 *  - DELETE clears both columns on every group row (idempotent undo)
 *  - cross-platform group: both verbs touch EVERY linked post (flag ≠ unmatch
 *    — UnifiedVideoLink rows are never written)
 *  - both an OWNER (role=BRAND) and a MANAGER (team member) may toggle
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
    // through), so every existing updateMany assertion keeps working.
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    // requireBrandSession resolves a MANAGER's brandId via findMany; the
    // route itself re-verifies orgType via user.findUnique.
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

import { POST, DELETE } from "@/app/api/brand/posts/[id]/irrelevant/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const CAMPAIGN_ID = "camp-1";

function params(id = "pp-1") {
  return { params: Promise.resolve({ id }) };
}
function req(method: "POST" | "DELETE", id = "pp-1") {
  return new NextRequest(`http://localhost/api/brand/posts/${id}/irrelevant`, {
    method,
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
  // Default: a BRAND (not COMMUNITY) org…
  mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  // …and a valid standalone post owned by a member creator on this campaign.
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
  // Locked membership re-resolution (Bugbot race fix): the tx client is the
  // same prisma mock; row locks are plain SELECTs here.
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(mocks.prisma),
  );
  mocks.prisma.$queryRaw.mockResolvedValue([{ id: "pp-1" }]);
  // Ungrouped by default — the in-tx re-read mirrors the guard's default.
  mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue(null);
});

describe("POST/DELETE /api/brand/posts/[id]/irrelevant — auth + IDOR", () => {
  it("returns 401 when unauthenticated (POST)", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(401);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated (DELETE)", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(401);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 403 for a COMMUNITY org (re-verified from the DB)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 403 for a CREATOR session (POST) — Mark Irrelevant is brand-only", async () => {
    // A creator (no BrandTeamMember rows) must never flag posts — even their
    // own. The flag is the BRAND's lens; creators keep matching, not this.
    mocks.getServerSession.mockResolvedValue({
      user: { id: CREATOR_ID, role: "CREATOR" },
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 403 for a CREATOR session (DELETE) — undo is brand-only too", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: CREATOR_ID, role: "CREATOR" },
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the post is not found", async () => {
    mocks.prisma.platformPost.findUnique.mockResolvedValue(null);
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the creator is NOT a member of the brand (IDOR)", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await POST(req("POST"), params());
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
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 for a post on the member's PERSONAL campaign (visible on the widened ledger, never flaggable)", async () => {
    // Member visibility DISPLAYS personal-campaign rows, but Mark Irrelevant
    // applies only to this-brand-campaign content: a null campaignId can
    // never equal the brand's campaign id, so the guard 404s it.
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: {
        userId: CREATOR_ID,
        campaignId: null,
        campaign: null,
      },
      unifiedVideoLink: null,
    });
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("scopes the membership check to THIS brand + the post's creator", async () => {
    await POST(req("POST"), params());
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: BRAND_ID, creatorId: CREATOR_ID } },
      select: { id: true },
    });
  });
});

describe("POST /api/brand/posts/[id]/irrelevant — marks (idempotent)", () => {
  it("stamps markedIrrelevantAt + markedIrrelevantBy on still-null rows only", async () => {
    const res = await POST(req("POST"), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, markedIrrelevant: true });

    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledTimes(1);
    const arg = mocks.prisma.platformPost.updateMany.mock.calls[0][0];
    // Idempotency: only rows not yet flagged are touched, so a re-POST
    // preserves the original markedIrrelevantAt/By audit stamp.
    expect(arg.where).toEqual({
      id: { in: ["pp-1"] },
      markedIrrelevantAt: null,
    });
    expect(arg.data.markedIrrelevantAt).toBeInstanceOf(Date);
    // The actor stamp is the literal "BRAND" (not a userId) — the creator
    // route's clear rules key off it (only "CREATOR" marks are undoable
    // by the creator).
    expect(arg.data.markedIrrelevantBy).toBe("BRAND");
  });

  it("re-POST on an already-flagged post succeeds with 0 updated rows", async () => {
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 0 });
    const res = await POST(req("POST"), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      markedIrrelevant: true,
      updatedRows: 0,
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
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-1",
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPostId: "pp-1" },
      { platformPostId: "pp-2" },
    ]);
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 2 });

    const res = await POST(req("POST"), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.updatedRows).toBe(2);
    const arg = mocks.prisma.platformPost.updateMany.mock.calls[0][0];
    expect(arg.where.id).toEqual({ in: ["pp-1", "pp-2"] });
  });

  it("scopes the in-tx member sweep to THIS brand's campaign (no cross-brand flagging)", async () => {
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
    await POST(req("POST"), params());
    // The locked membership re-read must pin the campaign — a corrupt
    // cross-campaign group can never let one brand flag another's posts.
    const txWhere = mocks.prisma.unifiedVideoLink.findMany.mock.calls.at(-1)![0]
      .where;
    expect(txWhere).toMatchObject({
      unifiedVideoId: "uv-1",
      platformPost: {
        connectedAccount: { campaign: { brandId: BRAND_ID } },
      },
    });
  });

  it("never writes UnifiedVideoLink rows (flag ≠ unmatch)", async () => {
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
    await POST(req("POST"), params());
    // The links are only READ (to resolve the group), never mutated — there
    // is no delete/update mock to call. Two reads: the guard's pre-read and
    // the in-transaction locked re-resolution (Bugbot race fix).
    expect(mocks.prisma.unifiedVideoLink.findMany).toHaveBeenCalledTimes(2);
  });
});

describe("DELETE /api/brand/posts/[id]/irrelevant — undoes (idempotent)", () => {
  it("clears markedIrrelevantAt + markedIrrelevantBy on every group row", async () => {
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

    const res = await DELETE(req("DELETE"), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, markedIrrelevant: false });
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1", "pp-2"] } },
      data: { markedIrrelevantAt: null, markedIrrelevantBy: null },
    });
  });

  it("re-DELETE on an already-clear post succeeds (idempotent no-op)", async () => {
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 1 });
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
  });

  it("clears ANY mark — including a CREATOR one (re-including is the brand's prerogative)", async () => {
    // The creator route may only clear CREATOR marks; the brand clear is
    // unconditional. Pin that the sweep carries NO markedIrrelevantBy filter.
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(200);
    const arg = mocks.prisma.platformPost.updateMany.mock.calls[0][0];
    expect(arg.where).toEqual({ id: { in: ["pp-1"] } });
    expect(arg.data).toEqual({
      markedIrrelevantAt: null,
      markedIrrelevantBy: null,
    });
  });
});

describe("POST /api/brand/posts/[id]/irrelevant — roles", () => {
  it("allows an OWNER (role=BRAND) to mark", async () => {
    authedOwner();
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalled();
  });

  it("allows a MANAGER (brand team member) to mark, stamping the BRAND actor", async () => {
    authedManager();
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(200);
    // The manager's resolved brandId scopes the membership check…
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: BRAND_ID, creatorId: CREATOR_ID } },
      select: { id: true },
    });
    // …and markedIrrelevantBy records the BRAND actor (who can undo: only
    // the brand), regardless of which team member clicked.
    const arg = mocks.prisma.platformPost.updateMany.mock.calls[0][0];
    expect(arg.data.markedIrrelevantBy).toBe("BRAND");
  });
});
