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

// ⚠️ THE SECOND ARGUMENT IS `notTrial`, AND IT USED TO BE `creditMetered`
// (2026-08-31). The route reads `trialFunded` from the session helper now,
// because `isCreditMeteredUser` stopped being a trial signal the day the owner
// put the trial back on credits — a trialing MAX is metered AND capped to one
// boosted campaign, and one boolean can no longer say both. The CASES below did
// not move an inch: the cap they assert is the same cap.
const asSession = (plan: string, notTrial = true) => ({
  userId: "u1",
  plan,
  creditMetered: true,
  trialFunded: !notTrial,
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
      // ⛳ MAX'S TWO NUMBERS ARE DIFFERENT NUMBERS, AND THIS IS THE ROUTE
      // THAT SHIPS BOTH. Owner, 2026-08-31: *"3 boosted ugc deals are
      // included in the subscription, and the user can spend credits to do
      // new ones for unlimited amount after that theres no cap of how many
      // they can pay for"*.
      //   · INCLUSION: a plain 3, crossing as 3.
      //   · CEILING:   unbounded, and `null` IS its wire spelling
      //     (`includedCountForWire` — `JSON.stringify(Infinity)` is `null`
      //     anyway, so the route maps it deliberately instead of by
      //     accident). ⛔ `null` here is UNLIMITED, never "unknown" and never
      //     zero: a client doing `?? 0` would cap a MAX subscriber at zero.
      //
      // A revision earlier the same day had BOTH as `null`, i.e. unlimited
      // FREE deals. That is the bug this asymmetry pins.
      entitledCount: 3,
      ceilingCount: null,
      campaigns: [
        { id: "c1", boosted: false },
        { id: "c2", boosted: true },
      ],
    });
  });

  it("⛳⛳ PRO SHIPS BOTH NUMBERS — 1 included, ceiling 3 (owner, 2026-08-31)", async () => {
    // Owner, verbatim: *"no for pro it's 1 boosted campaign included, with a
    // ceiling of 3"*. TWO fields, because they answer two questions: the
    // picker spends FREE slots, and the page needs the ceiling to know whether
    // "boost another for 30 credits" is still true. Also pins that
    // `includedCountForWire` only rewrites `Infinity` and passes a finite
    // number straight through.
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO"));
    findManyMock.mockResolvedValue([]);

    const res = await GET();

    expect(await res.json()).toMatchObject({
      eligible: true,
      entitledCount: 1,
      ceilingCount: 3,
    });
  });

  it("⛔ a TRIAL account is offered the CAPPED count, never MAX's unlimited", async () => {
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
    // ⛔ THE PICKER SPENDS **FREE** SLOTS ONLY, so the boundary is the
    // INCLUSION (PRO 1), never the ceiling (PRO 3). Two ids is the smallest
    // selection that crosses it. The 2nd and 3rd deals are bought from a
    // deal's own page, where they are priced.
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO")); // 1 included

    const res = await POST(postReq({ boostIds: ["c1", "c2"] }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ entitledCount: 1 });
    expect(boostCampaignMock).not.toHaveBeenCalled();
  });

  it("selecting WITHIN the allowance charges nothing — routes through boostCampaign for each id", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("MAX")); // unlimited
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    const res = await POST(postReq({ boostIds: ["c1", "c2"] }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      // MAX's INCLUSION is a plain 3 (owner, 2026-08-31), so it crosses as
      // 3. Only its CEILING is the unlimited one that becomes `null`.
      entitledCount: 3,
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
  // PRO includes ONE free deal (owner, 2026-08-31: *"no for pro it's 1 boosted
  // campaign included, with a ceiling of 3"*), so the boundary this regression
  // lives on is 1. ⛔ Not the ceiling of 3: this picker hands out FREE slots,
  // and comparing a selection against the ceiling is exactly how it would
  // silently charge again.
  it("selecting a campaign when the user has 1 included and 0 already boosted charges NOTHING", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO")); // 1 included
    findManyMock.mockResolvedValue([]); // 0 already boosted
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    const res = await POST(postReq({ boostIds: ["c1"] }));

    expect(res.status).toBe(200);
    expect(boostCampaignMock).toHaveBeenCalledTimes(1);
  });

  it("⛔ selecting a 2nd FREE slot is refused — the paid band is not sold from here", async () => {
    // The 2nd deal costs 30 credits a month. This screen never shows a price,
    // so it must never be the thing that buys one: the refusal names the
    // deal's own page, which does show it.
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO")); // 1 included
    findManyMock.mockResolvedValue([{ id: "b1" }]); // the free slot is gone
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    const res = await POST(postReq({ boostIds: ["c2"] }));

    expect(res.status).toBe(400);
    expect(boostCampaignMock).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body).toMatchObject({ entitledCount: 1, remainingIncluded: 0 });
    expect(body.error).toMatch(/30 credits a month/i);
    expect(body.error).not.toMatch(/upgrade to max/i);
  });

  it("AT THE CEILING the refusal stops naming a price and names Max", async () => {
    // Three live boosted deals is PRO's ceiling. There is nothing left to buy,
    // so a "30 credits a month" sentence here would advertise a purchase
    // `boostCampaign` refuses with PLAN_BOOST_CAP.
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO"));
    findManyMock.mockResolvedValue([{ id: "b1" }, { id: "b2" }, { id: "b3" }]);
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    const res = await POST(postReq({ boostIds: ["c4"] }));

    expect(res.status).toBe(400);
    expect(boostCampaignMock).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.error).toMatch(/upgrade to max/i);
    expect(body.error).not.toMatch(/credits/i);
  });

  it("the route's free-slot boundary and quoteCampaignBoost's AGREE for the same inputs", async () => {
    const { quoteCampaignBoost } = await import("@/lib/plan/boosted-campaigns");

    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO"));
    findManyMock.mockResolvedValue([]); // 0 already boosted -> 1 remaining
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    // quoteCampaignBoost says exactly 1 free slot remains for 0 already active
    // — the route must allow exactly 1 and refuse 2, the SAME boundary.
    expect(quoteCampaignBoost("PRO", 0).remainingIncluded).toBe(1);

    const withinRemaining = await POST(postReq({ boostIds: ["c1"] }));
    expect(withinRemaining.status).toBe(200);

    findManyMock.mockResolvedValue([]);
    const beyondRemaining = await POST(postReq({ boostIds: ["c1", "c2"] }));
    expect(beyondRemaining.status).toBe(400);
    expect(await beyondRemaining.json()).toMatchObject({ remainingIncluded: 1 });
  });
});
