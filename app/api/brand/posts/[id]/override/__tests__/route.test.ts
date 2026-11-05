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
    platformPost: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    campaign: { findUnique: vi.fn() },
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
  // Campaign rate (snapshot-less fallback) — $25 base past 1,000 views, no CPM.
  mocks.prisma.campaign.findUnique.mockResolvedValue({
    paymentPerVideo: 25,
    basePayMinViews: 1000,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
  });
  // The group rows the standard-original computation reads under lock: one
  // 5,000-view row carrying the $25 snapshot → STANDARD own-pay = 2500 cents.
  mocks.prisma.platformPost.findMany.mockResolvedValue([
    {
      viewCount: 5000,
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
      paymentPerVideoSnapshot: 25,
      basePayMinViewsSnapshot: 1000,
      viewBonusesSnapshot: null,
      viewBonusModeSnapshot: "REPLACE",
      cpmRateSnapshot: null,
      cpmViewUnitSnapshot: 1000,
      cpmCapViewsSnapshot: null,
      cpmTiersSnapshot: null,
      cpmModeSnapshot: "ADD",
      cpmMinViewsSnapshot: null,
    },
  ]);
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
      // Attribution is stamped in lockstep: BRAND source, the STANDARD original
      // pay (2500c) the override replaced, and no reason (none supplied).
      data: {
        manualEarningsOverride: 12.35,
        overrideSource: "BRAND",
        overrideOriginalCents: 2500,
        overrideReason: null,
      },
    });
  });

  it("accepts 0 as a valid custom amount (pays the video nothing)", async () => {
    const res = await PATCH(req({ override: 0 }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: {
        manualEarningsOverride: 0,
        overrideSource: "BRAND",
        overrideOriginalCents: 2500,
        overrideReason: null,
      },
    });
  });

  it("clears the override with null (reset to standard) — nulls all attribution", async () => {
    const res = await PATCH(req({ override: null }), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true, override: null, updatedRows: 1 });
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: {
        manualEarningsOverride: null,
        overrideSource: null,
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
    // A clear must NOT compute a standard original (no campaign read needed).
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  it("round-trip: set then clear leaves the column null on the same scope", async () => {
    await PATCH(req({ override: 75 }), params());
    await PATCH(req({ override: null }), params());
    const calls = mocks.prisma.platformPost.updateMany.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0].data).toEqual({
      manualEarningsOverride: 75,
      overrideSource: "BRAND",
      overrideOriginalCents: 2500,
      overrideReason: null,
    });
    expect(calls[1][0].data).toEqual({
      manualEarningsOverride: null,
      overrideSource: null,
      overrideOriginalCents: null,
      overrideReason: null,
    });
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
    expect(arg.data).toEqual({
      manualEarningsOverride: 99,
      overrideSource: "BRAND",
      overrideOriginalCents: 2500,
      overrideReason: null,
    });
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

  it("scopes the override sweep to the post's OWN deal (never another deal of the same brand)", async () => {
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
    const txWhere = mocks.prisma.unifiedVideoLink.findMany.mock.calls.at(-1)![0]
      .where;
    expect(txWhere.platformPost.connectedAccount.campaignId).toBe(CAMPAIGN_ID);
  });

  /** A grouped pp-1 (uv-1 = pp-1 + pp-2), with every raw lock logged in order. */
  function groupedWithLockLog(): string[] {
    const log: string[] = [];
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: {
        userId: CREATOR_ID,
        campaignId: CAMPAIGN_ID,
        campaign: { brandId: BRAND_ID },
      },
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
    });
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({ unifiedVideoId: "uv-1" });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPostId: "pp-2" },
      { platformPostId: "pp-1" },
    ]);
    mocks.prisma.$queryRaw.mockImplementation(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join("?");
        if (text.includes('"UnifiedVideo"')) log.push(`uv:${String(values[0])}`);
        else if (text.includes('"PlatformPost"')) log.push(`pp:${JSON.stringify(values[0])}`);
        return [{ id: "x" }];
      },
    );
    return log;
  }

  it("LOCK ORDER: the UnifiedVideo row FIRST, then the PlatformPost rows ordered by id", async () => {
    const log = groupedWithLockLog();
    const res = await PATCH(req({ override: 10 }), params());
    expect(res.status).toBe(200);
    expect(log).toEqual(["uv:uv-1", 'pp:["pp-1","pp-2"]']);
  });

  it("retries ONCE on a deadlock (P2034) and then succeeds", async () => {
    groupedWithLockLog();
    let calls = 0;
    mocks.prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => {
      calls++;
      if (calls === 1) throw Object.assign(new Error("deadlock"), { code: "P2034" });
      return fn(mocks.prisma);
    });
    const res = await PATCH(req({ override: 10 }), params());
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
  });

  it("answers a retryable 409 when the conflict persists (raw 40P01 via P2010, twice)", async () => {
    groupedWithLockLog();
    let calls = 0;
    mocks.prisma.$transaction.mockImplementation(async () => {
      calls++;
      throw Object.assign(new Error("raw deadlock"), { code: "P2010", meta: { code: "40P01" } });
    });
    const res = await PATCH(req({ override: 10 }), params());
    expect(res.status).toBe(409);
    expect((await res.json()).retryable).toBe(true);
    expect(calls).toBe(2);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("retries once when the post moved to another group between the resolve and the lock", async () => {
    groupedWithLockLog();
    // 1st attempt: resolve says uv-1, the re-read under the lock says uv-9.
    mocks.prisma.unifiedVideoLink.findUnique
      .mockResolvedValueOnce({ unifiedVideoId: "uv-1" })
      .mockResolvedValueOnce({ unifiedVideoId: "uv-9" });
    let calls = 0;
    mocks.prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => {
      calls++;
      return fn(mocks.prisma);
    });
    const res = await PATCH(req({ override: 10 }), params());
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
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

describe("PATCH /api/brand/posts/[id]/override — attribution", () => {
  it("stamps a supplied reason alongside BRAND source + standard original", async () => {
    const res = await PATCH(
      req({ override: 40, reason: "Bonus for great engagement" }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: {
        manualEarningsOverride: 40,
        overrideSource: "BRAND",
        overrideOriginalCents: 2500,
        overrideReason: "Bonus for great engagement",
      },
    });
  });

  it("captures the STANDARD original pay, NOT the override amount (regression)", async () => {
    // The row's standard own-pay is $25 (2500c). Overriding to $999 must record
    // overrideOriginalCents = 2500 — the amount the override REPLACED — so the
    // creator sees "$25.00 → $999.00", never "$999 → $999".
    await PATCH(req({ override: 999 }), params());
    const arg = mocks.prisma.platformPost.updateMany.mock.calls[0][0];
    expect(arg.data.manualEarningsOverride).toBe(999);
    expect(arg.data.overrideOriginalCents).toBe(2500);
    expect(arg.data.overrideOriginalCents).not.toBe(99900);
  });

  // NOTE: pre-F5 this wrote overrideOriginalCents 0 and returned 200 — a phantom
  // BRAND row that still paid $0. F5 makes that a 409 (see the F5 block below);
  // the standard-original-is-0-when-excluded computation is now unreachable via
  // a nonzero override, which is the whole point.

  it("treats a blank reason as absent (null)", async () => {
    await PATCH(req({ override: 40, reason: "   " }), params());
    const arg = mocks.prisma.platformPost.updateMany.mock.calls[0][0];
    expect(arg.data.overrideReason).toBeNull();
  });

  it("400s a reason over the 500-char limit", async () => {
    const res = await PATCH(
      req({ override: 40, reason: "x".repeat(501) }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("the brand can overwrite AND clear its OWN brand override (no self-lock)", async () => {
    // The creator-side brand-lock guard lives on the finances route only; the
    // brand route never gates on the stored source, so a brand can freely change
    // or reset an amount it set earlier.
    const overwrite = await PATCH(req({ override: 88 }), params());
    expect(overwrite.status).toBe(200);
    const clear = await PATCH(req({ override: null }), params());
    expect(clear.status).toBe(200);
    const calls = mocks.prisma.platformPost.updateMany.mock.calls;
    expect(calls.at(-2)![0].data.manualEarningsOverride).toBe(88);
    expect(calls.at(-1)![0].data).toEqual({
      manualEarningsOverride: null,
      overrideSource: null,
      overrideOriginalCents: null,
      overrideReason: null,
    });
  });
});

describe("PATCH /api/brand/posts/[id]/override — F5 creator-suppressed rows", () => {
  // A brand override on a creator-suppressed (excluded / marked-irrelevant)
  // member still resolves to $0 (group pay is `.some()`), silently voiding the
  // brand's decision. F5 refuses that write with a 409 rather than persist a
  // phantom "$0-effective BRAND" row.
  const snapshots = {
    paymentPerVideoSnapshot: 25,
    basePayMinViewsSnapshot: 1000,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
  } as const;
  function memberRow(
    over: { excludeFromEarnings?: boolean; markedIrrelevantAt?: Date | null },
  ) {
    return {
      viewCount: 5000,
      excludeFromEarnings: over.excludeFromEarnings ?? false,
      markedIrrelevantAt: over.markedIrrelevantAt ?? null,
      ...snapshots,
    };
  }

  it("409s a NONZERO override on an EXCLUDED member — no write (would silently pay $0)", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      memberRow({ excludeFromEarnings: true }),
    ]);
    const res = await PATCH(req({ override: 40 }), params());
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/excluded or marked irrelevant/i);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("409s a NONZERO override on a MARKED-IRRELEVANT member — no write", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      memberRow({ markedIrrelevantAt: new Date() }),
    ]);
    const res = await PATCH(req({ override: 40 }), params());
    expect(res.status).toBe(409);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("409s when ANY member of a group is suppressed (one excluded sibling zeroes the group)", async () => {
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
    // One clean member, one excluded → the group would still pay $0.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      memberRow({}),
      memberRow({ excludeFromEarnings: true }),
    ]);
    const res = await PATCH(req({ override: 99 }), params());
    expect(res.status).toBe(409);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("ALLOWS a $0 override on an excluded member (matches the suppression — no silent void)", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      memberRow({ excludeFromEarnings: true }),
    ]);
    const res = await PATCH(req({ override: 0 }), params());
    expect(res.status).toBe(200);
    const arg = mocks.prisma.platformPost.updateMany.mock.calls[0][0];
    expect(arg.data.manualEarningsOverride).toBe(0);
    expect(arg.data.overrideSource).toBe("BRAND");
  });

  it("ALLOWS a RESET (override null) on an excluded member — no phantom row created", async () => {
    // Clearing never creates a payable BRAND row, so suppression is irrelevant.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      memberRow({ excludeFromEarnings: true }),
    ]);
    const res = await PATCH(req({ override: null }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] } },
      data: {
        manualEarningsOverride: null,
        overrideSource: null,
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
  });

  it("does NOT over-block a nonzero override on a CLEAN member (regression)", async () => {
    // Default findMany row is clean (not excluded/irrelevant).
    mocks.prisma.platformPost.findMany.mockResolvedValue([memberRow({})]);
    const res = await PATCH(req({ override: 40 }), params());
    expect(res.status).toBe(200);
    const arg = mocks.prisma.platformPost.updateMany.mock.calls[0][0];
    expect(arg.data.manualEarningsOverride).toBe(40);
  });
});
