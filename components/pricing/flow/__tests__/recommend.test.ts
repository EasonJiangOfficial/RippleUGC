/**
 * THE PLAN RECOMMENDER, AS A PURE FUNCTION.
 *
 * ⬅️ REWRITTEN 2026-10-21, BECAUSE THE SPEC CHANGED. Owner: *"turn off boosted
 * posting across the board"*, *"revert the prices to the previous versions"*
 * and, on plans, *"Old plans exactly"*. The old suite pinned boosted deals,
 * boosted credits, boosted platforms and a Lite column. None of those exist
 * now: the recommendation is Pro or Max by deals and posts a day, and credits
 * pay for editing only. Every rule that survived (the smallest tier that fits,
 * the posting cap, the deal cap, the uplift, the zero guard, the deals story)
 * is still asserted here.
 *
 * ⚠️ NOT ONE EXPECTED VALUE IS TYPED. Every figure is computed from the SAME
 * modules `recommend.ts` reads, so the suite holds on whatever caps and
 * allotments `PLAN_LIMITS` and `MONTHLY_CREDIT_ALLOTMENT` carry.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  NEED_DEFAULTS,
  NEED_KEYS,
  RECOMMENDABLE_TIERS,
  clampNeeds,
  derivePosted,
  parseNeeds,
  planEditingBudget,
  recommendPlan,
  type PlanNeeds,
} from "../recommend";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { estimateCreditsFor, recommendPack } from "@/lib/credits/packs";
import {
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  MAX_UPLIFT_SHARE,
  computePlanVideoDay,
  type EarningsFlowInput,
} from "@/lib/landing/earnings-flow";

const needs = (over: Partial<PlanNeeds> = {}): PlanNeeds => ({
  ...NEED_DEFAULTS,
  ...over,
});

const editCredits = (edits: number) =>
  estimateCreditsFor({ premiumPosts: 0, edits }).editCredits;

/** A spread of answers the flow can give. */
const VOLUMES = [0, 1, 3, 5, 10, 30, 50];
const EDITS = [0, 0.25, 0.5, 1];
const DEALS = [0, 1, 2, 3, 5, 10, 25];

describe("the answers", () => {
  it("asks no boosted question — the shape is posted, edited, deals", () => {
    expect([...NEED_KEYS]).toEqual(["posted", "edited", "deals"]);
    expect(Object.keys(NEED_DEFAULTS).sort()).toEqual(["deals", "edited", "posted"]);
  });

  it("holds `edited` under `posted` — you cannot edit what you never post", () => {
    const out = clampNeeds({ posted: 10, edited: 50, deals: 2 });
    expect(out.edited).toBe(10);
  });

  it("rounds and floors rather than emitting a fraction or a negative", () => {
    expect(clampNeeds({ posted: -5, edited: 2.4, deals: 1.6 })).toEqual({
      posted: 0,
      edited: 0,
      deals: 2,
    });
  });

  it("treats a missing or non-numeric field as CORRUPTION, not a default", () => {
    expect(parseNeeds(null)).toBeNull();
    expect(parseNeeds({ posted: 10, edited: 0 })).toBeNull();
    expect(parseNeeds({ posted: "banana", edited: 0, deals: 1 })).toBeNull();
    expect(parseNeeds({ posted: Number.NaN, edited: 0, deals: 1 })).toBeNull();
  });

  it("still parses an answer set stored while boosted posting existed, and drops the boosted half", () => {
    const old = parseNeeds({ posted: 150, edited: 20, boosted: 90, deals: 2 });
    expect(old).toEqual({ posted: 150, edited: 20, deals: 2 });
  });

  it("derives the month from the volume answer, never from NEED_DEFAULTS", () => {
    const day = { ...FLOW_DEFAULTS, videosPerDay: 10 };
    expect(derivePosted(day)).toBe(10 * DAYS_PER_MONTH);
    const out = recommendPlan(needs({ posted: 1 }), day);
    expect(out.needs.posted).toBe(10 * DAYS_PER_MONTH);
  });
});

describe("Pro or Max, never Lite and never boosted", () => {
  it("only Pro and Max are candidates", () => {
    expect([...RECOMMENDABLE_TIERS].sort()).toEqual(["max", "pro"]);
  });

  it("never returns Lite or a boosted reason across the whole answer space, legacy payloads included", () => {
    const bad: string[] = [];
    for (const videosPerDay of VOLUMES) {
      for (const share of EDITS) {
        for (const deals of DEALS) {
          const day: EarningsFlowInput = { ...FLOW_DEFAULTS, videosPerDay };
          const posted = derivePosted(day);
          // A payload stored before 2026-10-21 can still carry `boosted`.
          const legacy = {
            posted,
            edited: Math.round(posted * share),
            deals,
            boosted: posted,
          } as PlanNeeds;
          for (const out of [recommendPlan(legacy), recommendPlan(legacy, day)]) {
            const where = `${videosPerDay}/${share}/${deals}`;
            if (!["pro", "max"].includes(out.recommended)) bad.push(`${where} -> ${out.recommended}`);
            if ((out.maxReason as string | null) === "boosted") bad.push(`${where} boosted reason`);
            if (out.tiers.some((row) => !["pro", "max"].includes(row.tier))) bad.push(`${where} lite row`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("carries no boosted field on the recommendation or on any tier row", () => {
    const out = recommendPlan(needs({ posted: 300, edited: 100, deals: 3 }), FLOW_DEFAULTS);
    for (const key of ["boostedDeals", "boostedCredits", "platforms"]) {
      expect(out, key).not.toHaveProperty(key);
    }
    for (const row of out.tiers) {
      for (const key of [
        "boostedCeiling",
        "boostedIncluded",
        "boostedFit",
        "creditsForBoosted",
        "creditsForDeals",
      ]) {
        expect(row, `${row.tier}.${key}`).not.toHaveProperty(key);
      }
    }
  });

  it("returns one row per tier on sale, Pro then Max", () => {
    expect(recommendPlan(needs()).tiers.map((row) => row.tier)).toEqual(["pro", "max"]);
  });
});

describe("credits pay for editing only", () => {
  it("prices the month as its edits, through the same estimator /credits uses", () => {
    const out = recommendPlan(needs({ posted: 200, edited: 40, deals: 2 }));
    for (const row of out.tiers) {
      expect(row.creditsNeeded).toBe(editCredits(40));
    }
  });

  it("a legacy boosted answer costs nothing extra", () => {
    const plain = recommendPlan(needs({ posted: 200, edited: 40, deals: 2 }));
    const legacy = recommendPlan({
      ...needs({ posted: 200, edited: 40, deals: 2 }),
      boosted: 200,
    } as PlanNeeds);
    expect(legacy.tiers.map((r) => r.creditsNeeded)).toEqual(
      plain.tiers.map((r) => r.creditsNeeded),
    );
  });

  it("charges NOTHING for posting", () => {
    const out = recommendPlan(needs({ posted: 300, edited: 0, deals: 1 }));
    for (const row of out.tiers) expect(row.creditsNeeded).toBe(0);
  });

  it("reads each tier's included credits from MONTHLY_CREDIT_ALLOTMENT", () => {
    const out = recommendPlan(needs());
    expect(out.tiers.find((r) => r.tier === "pro")?.creditsIncluded).toBe(
      MONTHLY_CREDIT_ALLOTMENT.PRO,
    );
    expect(out.tiers.find((r) => r.tier === "max")?.creditsIncluded).toBe(
      MONTHLY_CREDIT_ALLOTMENT.MAX,
    );
  });

  it("closes a shortfall with the SMALLEST pack that covers it", () => {
    const edits = Math.ceil((MONTHLY_CREDIT_ALLOTMENT.MAX * 2) / editCredits(1));
    const out = recommendPlan(needs({ posted: edits, edited: edits, deals: 1 }));
    expect(out.shortfall).toBeGreaterThan(0);
    expect(out.topUp).toEqual(recommendPack(out.shortfall));
  });
});

describe("the smallest tier that fits", () => {
  it("lands on PRO for the default month", () => {
    const out = recommendPlan(needs());
    expect(out.recommended).toBe("pro");
    expect(out.maxReason).toBeNull();
  });

  it("steps UP to MAX when the deal count alone is over Pro's cap", () => {
    const out = recommendPlan(
      needs({ posted: 30, edited: 0, deals: PLAN_LIMITS.pro.campaigns + 1 }),
    );
    expect(out.recommended).toBe("max");
    expect(out.maxReason).toBe("deals");
  });

  it("steps UP to MAX when Pro's own automation would pass Pro's daily cap", () => {
    const day: EarningsFlowInput = {
      videosPerDay: 30,
      basePayPerVideo: 25,
      minutesPerLeg: { ideate: 10, film: 3, edit: 3, post: 10 },
    };
    const out = recommendPlan(needs({ edited: 0, deals: 1 }), day);
    expect(out.uncappedVideosPerDay.pro).toBe(
      computePlanVideoDay(day, "pro", planEditingBudget(out.needs, "pro"))
        .uncappedVideosPerDay,
    );
    expect(out.uncappedVideosPerDay.pro).toBeGreaterThan(PLAN_LIMITS.pro.postsPerDay);
    expect(out.tiers.find((row) => row.tier === "pro")?.postsFit).toBe(false);
    expect(out.recommended).toBe("max");
    expect(out.maxReason).toBe("posts");
  });

  it("steps UP to MAX when Pro's included credits do not cover the editing and Max's do", () => {
    const perEdit = editCredits(1);
    const edits = Math.floor(MONTHLY_CREDIT_ALLOTMENT.MAX / perEdit);
    expect(editCredits(edits)).toBeGreaterThan(MONTHLY_CREDIT_ALLOTMENT.PRO);
    const out = recommendPlan(needs({ posted: edits, edited: edits, deals: 1 }));
    expect(out.recommended).toBe("max");
    expect(out.maxReason).toBe("credits");
  });

  it("falls back to the STATED day, never a multiple of it, with no answers", () => {
    const out = recommendPlan(needs({ posted: 150, deals: 1 }));
    for (const tier of RECOMMENDABLE_TIERS) {
      expect(out.uncappedVideosPerDay[tier]).toBe(out.postsPerDay);
    }
  });
});

describe("the uplift", () => {
  it("recommends MAX exactly when its day is ahead of Pro's by the owner's margin", () => {
    const out = recommendPlan(needs({ edited: 0, deals: 1 }), FLOW_DEFAULTS);
    const pro = out.videosPerDay.pro;
    const max = out.videosPerDay.max;
    const upliftFires = pro > 0 && max >= pro * (1 + MAX_UPLIFT_SHARE);
    expect(out.recommended).toBe(upliftFires ? "max" : "pro");
    // Review UI-1: the uplift is ideation, never editing (0 edits asked here).
    if (upliftFires) expect(out.maxReason).toBe("ideas");
  });

  it("⛔ does not hand the dearer plan to answers that model to zero", () => {
    const zero: EarningsFlowInput = {
      ...FLOW_DEFAULTS,
      minutesPerLeg: { ideate: 0, film: 0, edit: 0, post: 0 },
    };
    const out = recommendPlan(needs({ edited: 0, deals: 1 }), zero);
    expect(out.recommended).toBe("pro");
  });

  it("a MAX pick always carries a reason, and a PRO pick never does", () => {
    for (const videosPerDay of VOLUMES) {
      for (const deals of DEALS) {
        const day = { ...FLOW_DEFAULTS, videosPerDay };
        const out = recommendPlan(needs({ edited: 0, deals }), day);
        if (out.recommended === "max") expect(out.maxReason).not.toBeNull();
        else expect(out.maxReason).toBeNull();
      }
    }
  });
});

describe("the deals story", () => {
  it("divides THEIR day by THEIR deals, never by a constant", () => {
    const day = { ...FLOW_DEFAULTS, videosPerDay: 6 };
    const out = recommendPlan(needs({ deals: 2 }), day);
    expect(out.perDealRate).toBe(3);
  });

  it("never exceeds a capped tier's own campaign cap", () => {
    const out = recommendPlan(needs({ deals: 1 }), FLOW_DEFAULTS);
    for (const tier of RECOMMENDABLE_TIERS) {
      if (Number.isFinite(PLAN_LIMITS[tier].campaigns)) {
        expect(out.dealsPossible[tier]).toBeLessThanOrEqual(PLAN_LIMITS[tier].campaigns);
      }
    }
  });

  it("tells no deals story at all when they told us no deals", () => {
    const out = recommendPlan({ ...NEED_DEFAULTS, deals: 0 }, FLOW_DEFAULTS);
    expect(out.perDealRate).toBe(0);
    for (const tier of RECOMMENDABLE_TIERS) expect(out.dealsPossible[tier]).toBe(0);
  });
});

// Review n2: "does this tier include editing" is the editing rule
// (EDITING_UNLOCKED_PLANS), never the retired boosted publish-routing table.
describe("editing is read from the editing rule", () => {
  it("PRO and MAX include editing, and recommend.ts never reads publish routing", () => {
    const out = recommendPlan(NEED_DEFAULTS, FLOW_DEFAULTS);
    for (const row of out.tiers) expect(row.editingIncluded, row.tier).toBe(true);
    const src = readFileSync(join(process.cwd(), "components/pricing/flow/recommend.ts"), "utf8");
    expect(src).not.toMatch(/publish-routing|PLAN_PUBLISH_ROUTING/);
  });
});
