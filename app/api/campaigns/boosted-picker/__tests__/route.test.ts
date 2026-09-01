/**
 * `/api/campaigns/boosted-picker` — the route's WIRING and, most load-bearing,
 * its SERVER-AUTHORITATIVE refusal of a selection beyond the real allowance.
 *
 * The entitlement math itself (`boostedCampaignEntitlement`,
 * `TRIAL_BOOSTED_CAMPAIGN_CAP`) is NOT mocked here — it is PURE, so exercising
 * it for real is cheap and proves the route reads the SAME arithmetic every
 * other boosted-campaign surface does, rather than re-deriving a count of its
 * own that could drift.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireCreatorWithPlanMock = vi.fn();
const boostCampaignMock = vi.fn();
const findManyMock = vi.fn();
const countMock = vi.fn((..._a: unknown[]) => Promise.resolve(0));

vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => requireCreatorWithPlanMock(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      findMany: (...a: unknown[]) => findManyMock(...a),
      // The LIVE "slots already spent" figure added 2026-08-26, measured with
      // BOOSTED_CAMPAIGN_WHERE so the badge on FulfilmentChoice can never
      // disagree with what the charge path prices against.
      count: (...a: unknown[]) => countMock(...a),
    },
  },
}));

vi.mock("@/lib/plan/boosted-campaign-billing", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/plan/boosted-campaign-billing")
  >("@/lib/plan/boosted-campaign-billing");
  return {
    ...actual,
    boostCampaign: (...a: unknown[]) => boostCampaignMock(...a),
  };
});

import { NextRequest } from "next/server";

import { GET, POST } from "../route";

const asSession = (plan: string, creditMetered = true) => ({
  userId: "u1",
  plan,
  creditMetered,
  error: null,
});

const postReq = (body: unknown) =>
  new NextRequest("http://localhost/api/campaigns/boosted-picker", {
    method: "POST",
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  // Default: no campaigns already boosted. POST now queries this (the fix
  // below) to compare a selection against the REMAINING allowance, not the
  // total — individual tests override this to simulate slots already used.
  findManyMock.mockResolvedValue([]);
});

describe("GET — what the picker shows", () => {
  it("returns the real entitlement and the creator's own live campaigns", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("MAX"));
    findManyMock.mockResolvedValue([
      { id: "c1", name: "A", color: "#111", fulfilment: "NORMAL" },
      { id: "c2", name: "B", color: "#222", fulfilment: "BOOSTED" },
    ]);

    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      available: true,
      eligible: true,
      // ⬅️ INVERTED 2026-08-31. This asserted `entitledCount: 3` for MAX.
      // Owner, verbatim: *"For Pro Yeah limited to three boosted campaigns.
      // Once they meet the three, then obviously make them upgrade to max,
      // which is unlimited boosted campaigns."* MAX's inclusion is now
      // `Infinity`, and `null` IS its wire spelling (`includedCountForWire`
      // — `JSON.stringify(Infinity)` is `null` anyway, so the route maps it
      // deliberately instead of by accident). ⛔ `null` here is UNLIMITED,
      // never "unknown" and never zero: a client doing `?? 0` on the far
      // side would show a MAX subscriber zero included deals.
      entitledCount: null,
      campaigns: [
        { id: "c1", boosted: false },
        { id: "c2", boosted: true },
      ],
    });
  });

  it("PRO ships the real number — three, the count the owner capped it at (2026-08-31)", async () => {
    // The other half of the same ruling: PRO moved 1 → 3. A finite inclusion
    // must still cross the wire as a NUMBER, so this pins that
    // `includedCountForWire` only rewrites `Infinity` and passes 3 through.
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO"));
    findManyMock.mockResolvedValue([]);

    const res = await GET();

    expect(await res.json()).toMatchObject({ eligible: true, entitledCount: 3 });
  });

  it("⛔ a TRIAL account (creditMetered: false) is offered the CAPPED count, never MAX's unlimited", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("MAX", false));
    findManyMock.mockResolvedValue([]);

    const res = await GET();

    expect((await res.json()).entitledCount).toBe(1);
  });

  it("LITE gets entitledCount 0 and eligible: false — no dead-end button", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("LITE"));
    findManyMock.mockResolvedValue([]);

    const res = await GET();

    expect(await res.json()).toMatchObject({ eligible: false, entitledCount: 0 });
  });

  it("reports `available: false` when the fulfilment column is not deployed, never 500s", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO"));
    findManyMock.mockRejectedValue(
      Object.assign(new Error("column Campaign.fulfilment does not exist"), { code: "P2022" }),
    );

    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ available: false });
  });
});

describe("POST — server-authoritative selection", () => {
  it("⛔ refuses a selection larger than the REAL allowance, regardless of what the client sent", async () => {
    // ⬅️ MOVED 2026-08-31, not weakened: the boundary is the same, the
    // number under it changed. Owner, verbatim: *"For Pro Yeah limited to
    // three boosted campaigns."* PRO's inclusion went 1 → 3, so the old
    // fixture (two ids against an inclusion of 1) is now a selection the
    // route must ACCEPT. Four ids is the smallest selection that still
    // crosses the line, so this keeps testing the refusal and not the
    // happy path.
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO")); // 3 included

    const res = await POST(postReq({ boostIds: ["c1", "c2", "c3", "c4"] }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ entitledCount: 3 });
    expect(boostCampaignMock).not.toHaveBeenCalled();
  });

  it("selecting WITHIN the allowance charges nothing — routes through boostCampaign for each id", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("MAX")); // unlimited
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    const res = await POST(postReq({ boostIds: ["c1", "c2"] }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      // ⬅️ INVERTED 2026-08-31 (was `entitledCount: 3`). MAX is
      // `Infinity` now — owner: *"upgrade to max, which is unlimited
      // boosted campaigns"* — and unlimited crosses the wire as `null`.
      entitledCount: null,
      results: [
        { campaignId: "c1", ok: true },
        { campaignId: "c2", ok: true },
      ],
    });
    expect(boostCampaignMock).toHaveBeenCalledTimes(2);
    expect(boostCampaignMock).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1", plan: "MAX", campaignId: "c1" }),
    );
  });

  it("an empty selection (skip) is always valid and calls boostCampaign for nobody", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO"));

    const res = await POST(postReq({ boostIds: [] }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, results: [] });
    expect(boostCampaignMock).not.toHaveBeenCalled();
  });

  it("⛔ a TRIAL account is capped at 1, never MAX's unlimited, on the WRITE path too", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("MAX", false));

    const res = await POST(postReq({ boostIds: ["c1", "c2"] }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ entitledCount: 1 });
  });

  it("a duplicate id in the selection is deduped before counting against the allowance", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO")); // 1 included
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    const res = await POST(postReq({ boostIds: ["c1", "c1"] }));

    expect(res.status).toBe(200);
    expect(boostCampaignMock).toHaveBeenCalledTimes(1);
  });

  it("re-submitting the SAME selection twice does not double-apply — boostCampaign's own idempotency covers it, this route adds nothing on top", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO"));
    boostCampaignMock.mockResolvedValue({ ok: true, alreadyBoosted: true, chargedCredits: 0 });

    const first = await POST(postReq({ boostIds: ["c1"] }));
    const second = await POST(postReq({ boostIds: ["c1"] }));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(boostCampaignMock).toHaveBeenCalledTimes(2); // once per request — dedup is boostCampaign's job, not this route's
  });

  it("a per-campaign refusal (e.g. archived) is reported per id, not as a whole-request failure", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("MAX"));
    boostCampaignMock
      .mockResolvedValueOnce({ ok: true, chargedCredits: 0 })
      .mockResolvedValueOnce({ ok: false, reason: "ARCHIVED", message: "archived" });

    const res = await POST(postReq({ boostIds: ["c1", "c2"] }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      results: [
        { campaignId: "c1", ok: true },
        { campaignId: "c2", ok: false, reason: "ARCHIVED" },
      ],
    });
  });

  it("rejects a malformed body with a 400, never a 500", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO"));

    const res = await POST(postReq({ boostIds: "not-an-array" }));

    expect(res.status).toBe(400);
  });
});

// ══════════════════════════════════════════════════════════════════════════
// REGRESSION: the route compared a selection to the TOTAL allowance
// (`entitledCount`) instead of the REMAINING one. A creator who already had
// slots used (from a prior visit here, or from boosting directly on a
// campaign's own page) could pick MORE "free" campaigns than were actually
// left and get silently charged — 150 credits on a page that said "3 free
// included". `quoteCampaignBoost` already priced correctly against REMAINING;
// this route was the one that disagreed with it.
// ══════════════════════════════════════════════════════════════════════════
describe("POST — the REMAINING allowance, not the TOTAL (the 150-credit bug)", () => {
  // ⬅️ RE-BASED ON PRO, 2026-08-31. Every case below needs a plan with a
  // FINITE inclusion of three to have a boundary at all, and MAX stopped
  // being one: owner, verbatim: *"For Pro Yeah limited to three boosted
  // campaigns. Once they meet the three, then obviously make them upgrade
  // to max, which is unlimited boosted campaigns."* PRO (1 → 3) is now the
  // tier that holds three, so the regression these tests guard is asserted
  // where it can still fail — under MAX they would all pass vacuously.
  it("selecting a campaign when the user has 3 included and 0 already boosted charges NOTHING", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO")); // 3 included
    findManyMock.mockResolvedValue([]); // 0 already boosted
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    const res = await POST(postReq({ boostIds: ["c1"] }));

    expect(res.status).toBe(200);
    expect(boostCampaignMock).toHaveBeenCalledTimes(1);
  });

  it("selecting the 2nd and 3rd charge NOTHING", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO")); // 3 included
    findManyMock.mockResolvedValue([{ id: "b1" }]); // 1 already boosted -> 2 remaining
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    const res = await POST(postReq({ boostIds: ["c2", "c3"] }));

    expect(res.status).toBe(200);
    expect(boostCampaignMock).toHaveBeenCalledTimes(2);
  });

  it("selecting the 4th is REFUSED, and there is no longer any price it could be sold at", async () => {
    // ⬅️ RENAMED AND INVERTED 2026-08-31. This was "selecting the 4th
    // charges 150" — the old worry was that the route let three extra picks
    // through at 50 credits each. Owner, verbatim: *"Once they meet the
    // three, then obviously make them upgrade to max, which is unlimited
    // boosted campaigns."* Past the inclusion there is nothing to sell at
    // all: `quoteCampaignBoost` returns `chargeCredits: 0` with
    // `upgradeRequired`, and `boostCampaign` refuses with `PLAN_BOOST_CAP`.
    // The 400 this asserts is therefore now the ONLY correct answer, not
    // merely the cheaper of two — which makes the assertion stronger, not
    // weaker: `boostCampaign` must still never run.
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO")); // 3 included
    findManyMock.mockResolvedValue([{ id: "b1" }, { id: "b2" }, { id: "b3" }]); // 0 remaining
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    const res = await POST(postReq({ boostIds: ["c4", "c5", "c6"] }));

    expect(res.status).toBe(400);
    expect(boostCampaignMock).not.toHaveBeenCalled();
    expect(await res.json()).toMatchObject({ entitledCount: 3, remainingIncluded: 0 });
  });

  it("the route's charge decision and quoteCampaignBoost's price AGREE for the same inputs", async () => {
    const { quoteCampaignBoost } = await import("@/lib/plan/boosted-campaigns");

    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO")); // 3 included
    findManyMock.mockResolvedValue([{ id: "b1" }, { id: "b2" }]); // 2 already boosted -> 1 remaining
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    // quoteCampaignBoost says exactly 1 slot remains for 2 already active...
    // ⬅️ PRO, not MAX, since 2026-08-31: MAX's `remainingIncluded` is
    // `Infinity` and has no boundary left for the route to agree with.
    expect(quoteCampaignBoost("PRO", 2).remainingIncluded).toBe(1);

    // ...and the route must allow exactly 1 and refuse 2, the SAME boundary.
    const withinRemaining = await POST(postReq({ boostIds: ["c3"] }));
    expect(withinRemaining.status).toBe(200);

    findManyMock.mockResolvedValue([{ id: "b1" }, { id: "b2" }]);
    const beyondRemaining = await POST(postReq({ boostIds: ["c3", "c4"] }));
    expect(beyondRemaining.status).toBe(400);
    expect(await beyondRemaining.json()).toMatchObject({ remainingIncluded: 1 });
  });
});
