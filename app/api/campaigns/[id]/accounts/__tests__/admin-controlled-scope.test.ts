/**
 * POST /api/campaigns/[id]/accounts — THE CREATOR'S ATTACH ROUTE, and the one
 * behavioural change admin-controlled connection makes to it.
 *
 * This route is the creator's explicit "use this account for this campaign"
 * chokepoint. It must be INDISTINGUISHABLE from its pre-feature self on a
 * NORMAL campaign, which is 100% of production (all 195 campaigns are NORMAL).
 *
 * ═══ 2026-08-29 — THE BOOSTED REFUSAL NARROWED FROM THE CAMPAIGN TO THE
 *     ACCOUNT. THIS IS A DELIBERATE CHANGE OF RULE, NOT A WEAKENED TEST. ═════
 * Until now this file asserted that EVERY attach onto a boosted campaign was
 * 403 ADMIN_CONTROLLED, because a boosted deal had exactly one set of accounts
 * — the partner's. The owner asked for two, verbatim:
 *
 *   *"also allow boosted campagins to post normally aswell for normal api
 *   posting they have to connect their accounts again through api, there would
 *   be 2 sets of accounts for a ugc deal"*
 *
 * The second set is the creator's OWN OAuth accounts, so they must be able to
 * attach one to a boosted deal — a rule that refuses every attach makes the
 * feature impossible. The refusal therefore now asks about the ACCOUNT, through
 * the shared `refuseAdminControlledCampaignWrite`:
 *
 *   the creator's own OAuth account (a real token) → ALLOWED, this is the set
 *   a token-less PARTNER handle (accessToken "")   → REFUSED, exactly as before
 *
 * ⛔ NOTHING ABOUT THE PARTNER-BIND GUARD IS RELAXED, and §"a creator can never
 * touch a PARTNER account" below is the proof: a creator moving the partner's
 * handle ON or OFF a boosted deal is still 403 at both ends of the move.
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
    // `findMany` is the shared bind guard's campaign read (both ends of the
    // move); `connectedAccount.findUnique` is how it reads the account's RAIL
    // without the route ever selecting a token.
    campaign: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    connectedAccount: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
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

/**
 * Everything downstream of the campaign lookup, primed for success.
 *
 * ⚠️ `accessToken` IS PART OF THE FIXTURE. The route fetches the account row
 * with no `select`, so in production it holds the token, and the per-rail slot
 * probe derives the rail from it (`sameRailAsWhere`). A fixture without it
 * reads as a token-less PARTNER handle and probes the wrong slot.
 */
function seedAttachable(accessToken = "enc:real-oauth-token") {
  mocks.prisma.connectedAccount.findFirst
    .mockResolvedValueOnce({
      id: "acct-1",
      userId: "u1",
      platform: "INSTAGRAM",
      username: "a_ig",
      campaignId: null,
      accessToken,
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
  // ⚠️ `mockReset`, not `clearAllMocks`. A `mockResolvedValueOnce` QUEUE
  // survives `clearAllMocks` (it clears calls, not pending once-values), so a
  // test that refuses early leaves its unconsumed second value to be served to
  // the NEXT test's first call — which is exactly the false-red this file hit.
  mocks.prisma.connectedAccount.findFirst.mockReset();
  // Default: nothing the guard reads is admin-controlled, and the account being
  // attached is the creator's own (a real token ⇒ the API rail).
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.prisma.connectedAccount.findUnique.mockResolvedValue({
    accessToken: "enc:real-oauth-token",
  });
});

/** The bind guard sees campaign `c1` as BOOSTED (admin-controlled). */
function guardSeesBoosted() {
  mocks.prisma.campaign.findMany.mockResolvedValue([
    { id: "c1", fulfilment: "BOOSTED", archivedAt: null, masterCampaignId: null },
  ]);
}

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

describe("a BOOSTED campaign carries BOTH sets of accounts", () => {
  it("the creator's OWN account attaches — this is the normal-posting set", async () => {
    // THE OWNER'S ASK, and the case that used to 403. The account carries a
    // real OAuth token, so it is the creator's property and their rail.
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...BASE,
      fulfilment: "BOOSTED",
      archivedAt: null,
    });
    guardSeesBoosted();
    seedAttachable();
    const res = await call();
    expect(res.status).toBe(200);
    expect(mocks.prisma.connectedAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { campaignId: "c1" } }),
    );
  });

  it("⛔ a PARTNER handle is still 403 ADMIN_CONTROLLED, and is NOT moved", async () => {
    // The load-bearing half. A token-less handle is the partner's, sourced and
    // worked by them, and no creator request may bind or re-point it.
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...BASE,
      fulfilment: "BOOSTED",
      archivedAt: null,
    });
    guardSeesBoosted();
    mocks.prisma.connectedAccount.findUnique.mockResolvedValue({ accessToken: "" });
    seedAttachable("");
    const res = await call();
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe("ADMIN_CONTROLLED");
    expect(mocks.prisma.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("⛔ a PARTNER handle cannot be moved OFF a boosted deal either", async () => {
    // BOTH ENDS OF THE MOVE. Detaching by re-pointing at a normal campaign has
    // no admin-controlled TARGET, so a target-only check would wave it through.
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...BASE,
      fulfilment: "NORMAL",
      archivedAt: null,
    });
    mocks.prisma.campaign.findMany.mockResolvedValue([
      { id: "c1", fulfilment: "NORMAL", archivedAt: null, masterCampaignId: null },
      {
        id: "boosted_origin",
        fulfilment: "BOOSTED",
        archivedAt: null,
        masterCampaignId: null,
      },
    ]);
    mocks.prisma.connectedAccount.findUnique.mockResolvedValue({ accessToken: "" });
    mocks.prisma.connectedAccount.findFirst.mockResolvedValueOnce({
      id: "acct-1",
      userId: "u1",
      platform: "INSTAGRAM",
      username: "partner_ig",
      campaignId: "boosted_origin",
      accessToken: "",
    });
    const res = await call();
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe("ADMIN_CONTROLLED");
    expect(mocks.prisma.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("the platform slot is checked PER RAIL — the partner's handle does not take the creator's slot", async () => {
    // The blocker this whole change exists to remove. Before it, the slot query
    // was `{ campaignId, platform, disconnectedAt: null }` — the partner's
    // Instagram already sat in it, so the creator's own Instagram came back
    // 409 "already has Instagram connected".
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...BASE,
      fulfilment: "BOOSTED",
      archivedAt: null,
    });
    guardSeesBoosted();
    seedAttachable();
    await call();
    // The occupancy probe is the SECOND connectedAccount.findFirst (the first
    // is the ownership fetch).
    expect(mocks.prisma.connectedAccount.findFirst.mock.calls[1][0]).toMatchObject({
      where: { campaignId: "c1", platform: "INSTAGRAM", accessToken: { not: "" } },
    });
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
