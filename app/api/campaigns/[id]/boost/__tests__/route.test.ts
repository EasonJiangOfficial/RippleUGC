/**
 * `/api/campaigns/[id]/boost` — the route's WIRING.
 *
 * The charge model, the idempotency key and the suspension rules are the
 * driver's, and are covered in lib/plan/__tests__/boosted-campaign-billing.ts.
 * What is asserted HERE is the part only the route can get wrong, and every one
 * of these has money or a dead end behind it:
 *
 *   1. IT RESOLVES THE **EFFECTIVE** PLAN. 135 of production's 140 MAX rows are
 *      trial-created and a lapsed trial still STORES MAX — a route that passed
 *      the raw column would hand the partner rail, at $25/month of real cost per
 *      campaign, to every expired trial.
 *   2. 402 vs 403. A `402` sends the creator to a top-up; a `403` says no amount
 *      of money changes this. Sending a LITE creator to a checkout that cannot
 *      unblock them is the most likely way this route goes wrong.
 *   3. THE REFUSAL CARRIES THE NUMBERS. A shortfall the client has to parse out
 *      of prose is a client that will get it wrong.
 *   4. EVERY refusal reason has a status. The `Record` makes a NEW reason a
 *      compile error rather than a silent 400 — asserted from the tree so the
 *      map cannot fall behind the union.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireCreatorWithPlanMock = vi.fn();
const boostCampaignMock = vi.fn();
const unboostCampaignMock = vi.fn();
const previewCampaignBoostMock = vi.fn();

vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => requireCreatorWithPlanMock(),
}));

// DELETE moved behind the BOOSTED_CAMPAIGNS capability (owner 2026-08-26:
// *"you shouldnt be able to revert it to normal"*). These cases are about the
// route's mapping of driver results to statuses, not about WHO may call it, so
// the gate is stubbed open. The refusal itself is pinned in
// __tests__/admin-capabilities/unboost-creator-refused.test.ts.
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: async () => ({ userId: "admin-1", error: null }),
}));
// The route resolves the DEAL'S OWNER before calling the driver, never the
// admin's own id.
vi.mock("@/lib/prisma", () => ({
  prisma: { campaign: { findUnique: async () => ({ userId: "u1" }) } },
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: async () => null,
}));

vi.mock("@/lib/plan/boosted-campaign-billing", () => ({
  boostCampaign: (...a: unknown[]) => boostCampaignMock(...a),
  unboostCampaign: (...a: unknown[]) => unboostCampaignMock(...a),
  previewCampaignBoost: (...a: unknown[]) => previewCampaignBoostMock(...a),
}));

const isCreditExemptMock = vi.fn(async (_userId: string) => false);
vi.mock("@/lib/credits/debit", () => ({
  isCreditExempt: (userId: string) => isCreditExemptMock(userId),
}));

const impersonatingMock = vi.fn(() => false);
vi.mock("@/lib/community", () => ({
  resolveActingUserId: async (id: string) => ({ actingUserId: id, impersonating: impersonatingMock() }),
}));

import { DELETE, GET, POST } from "../route";

const params = { params: Promise.resolve({ id: "c1" }) };
const req = new Request("http://localhost/api/campaigns/c1/boost");

beforeEach(() => {
  vi.clearAllMocks();
  requireCreatorWithPlanMock.mockResolvedValue({
    userId: "u1",
    plan: "PRO",
    error: null,
  });
});

describe("GET — the quote the creator sees before confirming", () => {
  it("returns the preview for the acting creator's EFFECTIVE plan", async () => {
    previewCampaignBoostMock.mockResolvedValue({ available: true, chargeCredits: 50 });

    const res = await GET(req, params);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ chargeCredits: 50 });
    // `creditMetered` here is the route's `!trialFunded` — the TRIAL CAP's
    // input, not a metering answer. See the route for why the two parted ways
    // on 2026-08-31.
    expect(previewCampaignBoostMock).toHaveBeenCalledWith({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      creditMetered: true,
    });
  });

  it("⛔ passes the EFFECTIVE plan through, never a raw column", async () => {
    // A lapsed trial stores MAX and resolves to FREE. `requireCreatorWithPlan`
    // is the only thing that knows that, so the route must not read `user.plan`.
    requireCreatorWithPlanMock.mockResolvedValue({
      userId: "u1",
      plan: "FREE",
      error: null,
    });
    previewCampaignBoostMock.mockResolvedValue({ available: true });

    await GET(req, params);

    expect(previewCampaignBoostMock).toHaveBeenCalledWith(
      expect.objectContaining({ plan: "FREE" }),
    );
  });

  it("a FULL admin is never debited, so the preview carries no shortfall to block Boost", async () => {
    // lib/credits/debit.ts check (0a): `boostCampaign`'s debit is a no-op for
    // them, so a 0-balance shortfall would disable a button whose POST succeeds.
    previewCampaignBoostMock.mockResolvedValue({ chargeCredits: 30, shortfallCredits: 30 });
    isCreditExemptMock.mockResolvedValueOnce(true);

    const body = await (await GET(req, params)).json();

    expect(body).toMatchObject({ chargeCredits: 30, shortfallCredits: 0, unlimited: true });
    expect(isCreditExemptMock).toHaveBeenCalledWith("u1");
  });

  it("an admin leader using View as never paints their exemption onto the viewed creator", async () => {
    previewCampaignBoostMock.mockResolvedValue({ chargeCredits: 30, shortfallCredits: 30 });
    isCreditExemptMock.mockResolvedValueOnce(true);
    impersonatingMock.mockReturnValueOnce(true);
    const body = await (await GET(req, params)).json();
    expect(body).toMatchObject({ chargeCredits: 30, shortfallCredits: 30 });
    expect(body).not.toHaveProperty("unlimited");
  });

  it("PROVES THE ABOVE IS NOT VACUOUS: a creator's shortfall is passed through", async () => {
    previewCampaignBoostMock.mockResolvedValue({ chargeCredits: 30, shortfallCredits: 30 });

    const body = await (await GET(req, params)).json();

    expect(body).toMatchObject({ chargeCredits: 30, shortfallCredits: 30 });
    expect(body).not.toHaveProperty("unlimited");
  });

  it("an unauthenticated caller gets the session helper's own error response", async () => {
    const { NextResponse } = await import("next/server");
    requireCreatorWithPlanMock.mockResolvedValue({
      userId: null,
      plan: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await GET(req, params);

    expect(res.status).toBe(401);
    expect(previewCampaignBoostMock).not.toHaveBeenCalled();
  });
});

describe("POST — turning boosting on", () => {
  it("lets the resolved ADMIN creator plan reach the charging backend", async () => {
    requireCreatorWithPlanMock.mockResolvedValue({
      userId: "u1",
      plan: "MAX",
      creditMetered: true,
      trialFunded: false,
      error: null,
    });
    boostCampaignMock.mockResolvedValue({
      ok: true,
      campaignId: "c1",
      chargedCredits: 30,
      withinInclusion: false,
    });

    const res = await POST(req, params);

    expect(res.status).toBe(200);
    expect(boostCampaignMock).toHaveBeenCalledWith({
      userId: "u1",
      plan: "MAX",
      campaignId: "c1",
      creditMetered: true,
    });
  });

  it("returns the driver's result on success", async () => {
    boostCampaignMock.mockResolvedValue({
      ok: true,
      campaignId: "c1",
      chargedCredits: 50,
      withinInclusion: false,
    });

    const res = await POST(req, params);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, chargedCredits: 50 });
  });

  it("⛔ INSUFFICIENT_CREDITS is 402 AND carries the shortfall", async () => {
    // 402 means "buy credits and this works". The numbers ride along so the
    // client never has to parse them out of the message.
    boostCampaignMock.mockResolvedValue({
      ok: false,
      reason: "INSUFFICIENT_CREDITS",
      message: "insufficient credits",
      requiredCredits: 50,
      balanceCredits: 10,
      shortfallCredits: 40,
    });

    const res = await POST(req, params);

    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({
      reason: "INSUFFICIENT_CREDITS",
      requiredCredits: 50,
      balanceCredits: 10,
      shortfallCredits: 40,
    });
  });

  // ⛳⛳ REVERSED 2026-08-31. This case asserted that PARTNER_CALL_REQUIRED
  // mapped to 403 — "money cannot substitute for the call". The refusal itself
  // was deleted (owner: *"that shoudlnt be a thing"*, *"it doesnt depend on
  // jumping on a call"*), so what is guarded now is that an unbooked boost
  // SUCCEEDS and still carries the account-setup step in its body.
  it("an unbooked boost is 200, and reports the outstanding setup call", async () => {
    boostCampaignMock.mockResolvedValue({
      ok: true,
      campaignId: "c1",
      alreadyBoosted: false,
      chargedCredits: 0,
      withinInclusion: true,
      balanceCredits: 100,
      cycleKey: "2026-07",
      quote: {},
      partnerCallRequired: true,
    });

    const res = await POST(req, params);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ partnerCallRequired: true });
  });

  it("⛔ PLAN_NOT_ELIGIBLE is 403, NOT 402 — money cannot fix it", async () => {
    boostCampaignMock.mockResolvedValue({
      ok: false,
      reason: "PLAN_NOT_ELIGIBLE",
      message: "no premium rail on this plan",
    });

    const res = await POST(req, params);

    expect(res.status).toBe(403);
    const body = await res.json();
    // No credit numbers at all — a LITE creator must not be sent to a checkout.
    expect(body).not.toHaveProperty("shortfallCredits");
    // THE OTHER HALF OF THE DEAD END. The body used to be `{ error, reason }`
    // only, so `planRefusalAction` returned null for it and even a correct
    // PlanRefusalNotice rendered with no button. Fixing only the components
    // would have left every refusal that arrives over the WIRE inert.
    expect(body.upgradeRequired).toBe(true);
  });

  it("TRIAL_BOOST_CAP is an entitlement refusal and carries upgradeRequired", async () => {
    boostCampaignMock.mockResolvedValue({
      ok: false,
      reason: "TRIAL_BOOST_CAP",
      message: "trial cap",
    });

    const res = await POST(req, params);

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ upgradeRequired: true });
  });

  it("INSUFFICIENT_CREDITS does NOT set upgradeRequired — credits, not a plan, unblock it", async () => {
    boostCampaignMock.mockResolvedValue({
      ok: false,
      reason: "INSUFFICIENT_CREDITS",
      message: "insufficient credits",
      requiredCredits: 50,
      balanceCredits: 10,
      shortfallCredits: 40,
    });

    expect((await (await POST(req, params)).json()).upgradeRequired).toBeUndefined();
  });

  it("PARTNER_CALL_REQUIRED does NOT set upgradeRequired — a call unblocks it, not a plan", async () => {
    boostCampaignMock.mockResolvedValue({
      ok: false,
      reason: "PARTNER_CALL_REQUIRED",
      message: "book the call",
    });

    expect((await (await POST(req, params)).json()).upgradeRequired).toBeUndefined();
  });

  it("BILLING_UNAVAILABLE is 503 — the migration is not deployed, the request is fine", async () => {
    boostCampaignMock.mockResolvedValue({
      ok: false,
      reason: "BILLING_UNAVAILABLE",
      message: "not switched on here",
    });

    const res = await POST(req, params);

    expect(res.status).toBe(503);
  });

  it("a campaign that is not the creator's is 404", async () => {
    boostCampaignMock.mockResolvedValue({
      ok: false,
      reason: "NOT_FOUND",
      message: "Campaign not found",
    });

    expect((await POST(req, params)).status).toBe(404);
  });

  it("an archived campaign is 409 — a state conflict, not a permission problem", async () => {
    boostCampaignMock.mockResolvedValue({
      ok: false,
      reason: "ARCHIVED",
      message: "archived",
    });

    expect((await POST(req, params)).status).toBe(409);
  });
});

describe("DELETE — turning boosting off", () => {
  it("un-boosts and reports the period already paid for", async () => {
    unboostCampaignMock.mockResolvedValue({
      ok: true,
      campaignId: "c1",
      alreadyNormal: false,
      paidThroughCycleKey: "2026-07-15",
    });

    const res = await DELETE(req, params);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ paidThroughCycleKey: "2026-07-15" });
  });

  it("⛔ does NOT need the plan — un-boosting must work after a downgrade", async () => {
    // A boost that is costing the owner $25/month must still be switchable off
    // after the creator drops to LITE. Since 2026-08-26 an ADMIN does the
    // switching, and this route no longer reads the plan at all, so the
    // property is now structural rather than conditional: the driver is called
    // with the OWNER's id and nothing else.
    requireCreatorWithPlanMock.mockResolvedValue({
      userId: "u1",
      plan: "LITE",
      error: null,
    });
    unboostCampaignMock.mockResolvedValue({ ok: true, campaignId: "c1" });

    expect((await DELETE(req, params)).status).toBe(200);
    expect(unboostCampaignMock).toHaveBeenCalledWith({ userId: "u1", campaignId: "c1" });
  });

  it("a campaign that is not the creator's is 404", async () => {
    unboostCampaignMock.mockResolvedValue({
      ok: false,
      reason: "NOT_FOUND",
      message: "Campaign not found",
    });

    expect((await DELETE(req, params)).status).toBe(404);
  });
});

describe("⛔ EVERY refusal reason has a status — derived from the tree", () => {
  it("the status map covers the whole BoostRefusalReason union", async () => {
    // A reason with no entry would default to 400 and a payment problem would
    // render as a validation bug. The union lives in the driver and the map
    // lives in the route, so this reads BOTH sources rather than restating
    // either — add a reason without a status and this fails naming it.
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const { stripComments } = await import("@/__tests__/design/strip-comments");

    const driver = stripComments(
      readFileSync(
        fileURLToPath(
          new URL("../../../../../../lib/plan/boosted-campaign-billing.ts", import.meta.url),
        ),
        "utf8",
      ),
    );
    const routeSrc = stripComments(
      readFileSync(fileURLToPath(new URL("../route.ts", import.meta.url)), "utf8"),
    );

    const unionBlock = driver.slice(
      driver.indexOf("export type BoostRefusalReason"),
      driver.indexOf(";", driver.indexOf("export type BoostRefusalReason")),
    );
    const reasons = [...unionBlock.matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]);
    expect(reasons.length).toBeGreaterThan(5);

    const mapBlock = routeSrc.slice(
      routeSrc.indexOf("const REFUSAL_STATUS"),
      routeSrc.indexOf("};", routeSrc.indexOf("const REFUSAL_STATUS")),
    );
    for (const reason of reasons) {
      expect(mapBlock, `${reason} has no HTTP status`).toContain(`${reason}:`);
    }
  });
});

describe("confirmed charge contract", () => {
  it("passes the confirmed zero ceiling and maps a changed price to409", async () => {
    boostCampaignMock.mockResolvedValue({ ok: false, reason: "PRICE_CHANGED", message: "Review the updated price", requiredCredits: 30 });
    const response = await POST(new Request("http://localhost/api/campaigns/c1/boost", { method: "POST", body: JSON.stringify({ maxChargeCredits: 0 }) }), params);
    expect(response.status).toBe(409);
    expect(boostCampaignMock).toHaveBeenCalledWith(expect.objectContaining({ maxChargeCredits: 0 }));
  });
  it.each(["bad-json", JSON.stringify({ maxChargeCredits: -1 }), JSON.stringify({ maxChargeCredits: "30" })])("rejects malformed confirmation before billing: %s", async body => {
    const response = await POST(new Request("http://localhost/api/campaigns/c1/boost", { method: "POST", body }), params);
    expect(response.status).toBe(400);
    expect(boostCampaignMock).not.toHaveBeenCalled();
  });
  it("quotes an uncreated deal through the creator gate", async () => {
    const { GET: quote } = await import("../../../boost-quote/route");
    previewCampaignBoostMock.mockResolvedValue({ chargeCredits: 30 });
    expect(await (await quote()).json()).toMatchObject({ chargeCredits: 30 });
    expect(previewCampaignBoostMock).toHaveBeenCalledWith({ userId: "u1", plan: "PRO", creditMetered: true });
    requireCreatorWithPlanMock.mockResolvedValue({ error: new Response("unauthorized", { status: 401 }) });
    previewCampaignBoostMock.mockClear();
    expect((await quote()).status).toBe(401);
    expect(previewCampaignBoostMock).not.toHaveBeenCalled();
  });
  it("the uncreated-deal quote carries unlimited for a full admin only", async () => {
    const { GET: quote } = await import("../../../boost-quote/route");
    previewCampaignBoostMock.mockResolvedValue({ chargeCredits: 30, recurringCredits: 30, shortfallCredits: 30 });
    const creator = await (await quote()).json();
    expect(creator).toMatchObject({ chargeCredits: 30, shortfallCredits: 30 });
    expect(creator).not.toHaveProperty("unlimited");
    isCreditExemptMock.mockResolvedValueOnce(true);
    // The price stays: it is the POST's accepted maximum. Only the shortfall goes.
    expect(await (await quote()).json()).toEqual({ chargeCredits: 30, recurringCredits: 30, shortfallCredits: 0, unlimited: true });
  });
});
