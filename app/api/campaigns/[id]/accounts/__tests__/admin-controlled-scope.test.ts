/**
 * POST /api/campaigns/[id]/accounts — THE CREATOR'S ATTACH ROUTE, and the one
 * behavioural change admin-controlled connection makes to it.
 *
 * This route is the creator's explicit "use this account for this campaign"
 * chokepoint. Boosted campaigns are admin-connected, so it must refuse there —
 * and it must be INDISTINGUISHABLE from its pre-feature self everywhere else,
 * which is 100% of production (all 195 campaigns are NORMAL).
 *
 * WHAT WOULD SHIP WITHOUT THIS FILE: a `!== "NORMAL"` check, or a check placed
 * before the ownership fence, or a check that 403s a campaign whose
 * `fulfilment` came back `undefined` because the migration is not deployed —
 * i.e. every campaign in production, on the day it merged.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  triggerMatch: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    connectedAccount: { findFirst: vi.fn(), update: vi.fn() },
  },
}));
vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/matching/trigger", () => ({
  triggerMatchIfCampaignCrossPlatform: (...a: unknown[]) => mocks.triggerMatch(...a),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  reconcileBrandInspiration: vi.fn().mockResolvedValue({ ok: true }),
  reconcileGroupInspiration: vi.fn().mockResolvedValue({ ok: true }),
  syncBrandInspirationForCreator: vi.fn().mockResolvedValue(undefined),
  syncGroupInspirationForCreator: vi.fn().mockResolvedValue(undefined),
}));

import { POST } from "@/app/api/campaigns/[id]/accounts/route";

const call = () =>
  POST(
    new NextRequest("http://test/api/campaigns/c1/accounts", {
      method: "POST",
      body: JSON.stringify({ accountId: "acct-1" }),
    }),
    { params: Promise.resolve({ id: "c1" }) },
  );

/** Everything downstream of the campaign lookup, primed for success. */
function seedAttachable() {
  mocks.prisma.connectedAccount.findFirst
    .mockResolvedValueOnce({
      id: "acct-1",
      userId: "u1",
      platform: "INSTAGRAM",
      username: "a_ig",
      campaignId: null,
    })
    .mockResolvedValueOnce(null);
  mocks.prisma.connectedAccount.update.mockResolvedValue({
    id: "acct-1",
    platform: "INSTAGRAM",
    username: "a_ig",
    campaignId: "c1",
  });
}

const BASE = { id: "c1", userId: "u1", brandId: null, masterCampaignId: null };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: "u1", error: null });
  mocks.triggerMatch.mockResolvedValue(undefined);
});

describe("a NORMAL campaign is untouched", () => {
  it.each([
    ["fulfilment: NORMAL (the deployed state)", { fulfilment: "NORMAL" }],
    ["fulfilment absent (migration NOT deployed — production today)", {}],
    ["fulfilment null", { fulfilment: null }],
  ])("%s → 200, the account is attached", async (_label, extra) => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...BASE,
      archivedAt: null,
      ...extra,
    });
    seedAttachable();
    const res = await call();
    expect(res.status).toBe(200);
    expect(mocks.prisma.connectedAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { campaignId: "c1" } }),
    );
  });

  it("adds NO extra database round-trip — the check reads the row already fetched", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...BASE,
      fulfilment: "NORMAL",
      archivedAt: null,
    });
    seedAttachable();
    await call();
    // One campaign lookup, exactly as before this feature.
    expect(mocks.prisma.campaign.findFirst).toHaveBeenCalledTimes(1);
  });
});

describe("a BOOSTED campaign is admin-connected", () => {
  it("⛔ 403 ADMIN_CONTROLLED, and the account is NOT moved", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...BASE,
      fulfilment: "BOOSTED",
      archivedAt: null,
    });
    seedAttachable();
    const res = await call();
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe("ADMIN_CONTROLLED");
    expect(mocks.prisma.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("the refusal happens AFTER the ownership 404 — a stranger learns nothing", async () => {
    // Ordering matters: refusing before the ownership fence would tell an
    // attacker "campaign X exists and is boosted" for any id they guess.
    mocks.prisma.campaign.findFirst.mockResolvedValue(null); // not this user's
    const res = await call();
    expect(res.status).toBe(404);
    // "UGC Deal" is the user-facing term everywhere the UI speaks (c3c7ac552);
    // the code still calls it a campaign. Still the exact, single-key neutral
    // refusal — "not yours" must stay indistinguishable from "does not exist".
    expect(await res.json()).toEqual({ error: "UGC Deal not found" });
  });

  it("an ARCHIVED boosted campaign still attaches — it is not admin-controlled", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...BASE,
      fulfilment: "BOOSTED",
      archivedAt: new Date(),
    });
    seedAttachable();
    expect((await call()).status).toBe(200);
  });
});
