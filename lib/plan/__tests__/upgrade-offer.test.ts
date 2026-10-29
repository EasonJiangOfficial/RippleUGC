/**
 * THE UPGRADE PROMPT NAMES THE TIER ABOVE THE READER, OR NAMES NOTHING.
 *
 * Owner, 2026-09-06, verbatim: *"also make sure theres things telling people to
 * upgrade from lite to pro or pro to max depending on what new plan theyre
 * on"*.
 *
 * The failure this pins is the one the owner has reported twice before under a
 * different name (see components/layout/__tests__/sidebar-never-sells-a-paying-plan.test.tsx,
 * 2026-08-28: *"I logged in on a max account but then it had a thing that said
 * upgrade to pro"*). Selling a creator the tier they already hold is the single
 * most embarrassing thing this product can print, and every previous fix was a
 * per-surface one. This file pins the DECISION instead, so a surface that
 * re-derives it still has one true answer to be wrong about.
 *
 * It also pins the two copy rulings, because both are the kind of thing that
 * reads fine and is a lie:
 *   · a PRO→MAX sell may NOT claim a new FEATURE (PRO and MAX have the same
 *     feature access; the difference is allotment);
 *   · LITE may NOT be described as a metered plan with zero credits — it is
 *     outside the credit system entirely.
 */
import { describe, expect, it } from "vitest";

import { LEGACY_LITE_LIMITS, PLAN_FEATURES, PLAN_LIMITS } from "@/lib/plan-features";
import { PLAN_TIERS, type PlanTier } from "@/lib/plan-tiers";
import {
  LITE_TO_PRO_FEATURE_GAINS,
  MAX_UPGRADE_REASONS,
  PRO_UPGRADE_REASONS,
  planUpgradeOffer,
  planUpgradeTier,
  UPGRADE_TIER_BY_PLAN,
} from "@/lib/plan/upgrade-offer";

describe("the tier an upgrade prompt is allowed to name", () => {
  it("sells PRO to LITE, MAX to PRO, and nothing to MAX", () => {
    expect(planUpgradeTier("LITE")).toBe("PRO");
    expect(planUpgradeTier("PRO")).toBe("MAX");
    // ⛔ The whole point. A MAX creator has nothing above them.
    expect(planUpgradeTier("MAX")).toBeNull();
    expect(planUpgradeOffer("MAX")).toBeNull();
  });

  it("sells nothing to ADMIN, which is not a billing tier", () => {
    expect(planUpgradeOffer("ADMIN")).toBeNull();
  });

  it("routes the retired FREE tier to PRO rather than leaving it undefined", () => {
    expect(planUpgradeOffer("FREE")?.tier).toBe("PRO");
  });

  it("covers every plan tier, so a new tier cannot inherit the wrong sell", () => {
    for (const tier of PLAN_TIERS) {
      expect(Object.keys(UPGRADE_TIER_BY_PLAN)).toContain(tier);
    }
  });

  it("never names the tier the creator is already on", () => {
    for (const tier of PLAN_TIERS as readonly PlanTier[]) {
      const offer = planUpgradeOffer(tier);
      if (!offer) continue;
      expect(offer.tier).not.toBe(tier);
      expect(offer.cta).toBe(`Upgrade to ${offer.tierLabel}`);
      // A sell with no reasons is a button with no argument behind it.
      expect(offer.reasons.length).toBeGreaterThan(0);
    }
  });

  it("exits to the ONE upgrade destination the product already uses", () => {
    expect(planUpgradeOffer("LITE")?.action.href).toBe("/pricing");
    expect(planUpgradeOffer("PRO")?.action.href).toBe("/pricing");
  });
});

describe("PRO → MAX sells volume, never features", () => {
  /**
   * Owner ruling: PRO and MAX have the SAME feature access — *"insp section,
   * auto editing, auto posting, all the features"*. The gap is allotment.
   */
  it("every MAX reason is a headroom delta between two enforced numbers", () => {
    // ⬅️ 2026-10-23: no credit line. Credits are bought packs for editing,
    // not an allotment an upgrade raises.
    expect(MAX_UPGRADE_REASONS).toContain(
      `${PLAN_LIMITS.max.postsPerDay} posts a day, up from ${PLAN_LIMITS.pro.postsPerDay}`,
    );
    // Every line states a movement between two quantities.
    for (const reason of MAX_UPGRADE_REASONS) {
      expect(reason).toMatch(/up from/);
      expect(reason).not.toMatch(/planner|runway|slot/i);
    }
  });

  it("claims no capability PRO does not already have", () => {
    // The tree holds exactly one genuine MAX-only feature — the Inspiration
    // research agent, `pro: false / max: true`. It is deliberately excluded:
    // the 2026-09-06 ruling above is later and explicit, and under-selling MAX
    // is survivable where mis-selling it is not.
    const maxOnlyFeatures = PLAN_FEATURES.filter(
      (f) => f.pro === false && f.max !== false,
    ).map((f) => f.feature);
    for (const feature of maxOnlyFeatures) {
      expect(MAX_UPGRADE_REASONS).not.toContain(feature);
    }
  });

  it("uses boosted vocabulary and never the word premium", () => {
    for (const reason of [...MAX_UPGRADE_REASONS, ...PRO_UPGRADE_REASONS]) {
      expect(reason.toLowerCase()).not.toContain("premium");
    }
  });
});

describe("LITE → PRO sells what LITE genuinely cannot do", () => {
  it("promises only capabilities PRO actually has", () => {
    // The research agent is `lite: false, pro: false` — buying PRO does not get
    // it, so promising it would be a mis-sell.
    expect(LITE_TO_PRO_FEATURE_GAINS).not.toContain("Research agent");
    for (const feature of LITE_TO_PRO_FEATURE_GAINS) {
      const row = PLAN_FEATURES.find((f) => f.feature === feature);
      expect(row?.lite).toBe(false);
      expect(row?.pro).not.toBe(false);
    }
  });

  it("names the inspiration scraper, which is the real Pro-and-Max gate", () => {
    expect(LITE_TO_PRO_FEATURE_GAINS).toContain("Video inspiration scraper");
  });

  it("sells editing as a capability", () => {
    expect(PRO_UPGRADE_REASONS.some((r) => r.startsWith("Video editing done for you"))).toBe(true);
  });

  // ⬅️ 2026-10-23: the two credit lines ("56 credits a month for editing. Lite
  // does not use credits at all", "80 editing credits a month, up from 56")
  // are gone. Credits are bought packs, not an allotment an upgrade raises.
  it("states no credit allotment in either offer", () => {
    for (const reason of [...PRO_UPGRADE_REASONS, ...MAX_UPGRADE_REASONS]) {
      // No credit text at all: the PLAN_FEATURES credits row ("Credits for
      // editing (4 per video)") also has `lite: false`, and is filtered out.
      expect(reason).not.toMatch(/credits/i);
    }
  });

  // ⬅️ SPEC CHANGE 2026-10-21. The pre-V2 ladder put PRO back at 10 posts a
  // day while existing LITE subscribers keep 40, so "10 API posts a day, up
  // from 40" would be a false line. A reason may only name a number that goes
  // UP; one that goes down is left out rather than misstated.
  // 2026-10-23 ruling: Lite posts 5 a day and Pro 20, so the posts line is a
  // real gain again; every "up from" still has to go up.
  it("states only the headroom PRO really adds over LITE", () => {
    expect(PLAN_LIMITS.pro.postsPerDay).toBeGreaterThan(PLAN_LIMITS.lite.postsPerDay);
    expect(PRO_UPGRADE_REASONS).toContain(
      `${PLAN_LIMITS.pro.postsPerDay} posts a day, up from ${PLAN_LIMITS.lite.postsPerDay}`,
    );
    for (const reason of PRO_UPGRADE_REASONS) {
      const m = /^(\d+) .*, up from (\d+)$/.exec(reason);
      if (m) expect(Number(m[1])).toBeGreaterThan(Number(m[2]));
    }
    if (PLAN_LIMITS.pro.refreshesPerDay > PLAN_LIMITS.lite.refreshesPerDay) {
      expect(PRO_UPGRADE_REASONS).toContain(
        `${PLAN_LIMITS.pro.refreshesPerDay} view refreshes a day, up from ${PLAN_LIMITS.lite.refreshesPerDay}`,
      );
    }
  });
});

/**
 * Review m3. A legacy Lite subscriber keeps 40 posts a day; PRO has 20.
 * The PRO offer that creator sees must say so before the click, and no other
 * plan's offer may carry a loss line.
 */
describe("what goes DOWN on the tier being sold", () => {
  // 2026-10-23 ruling: only a LEGACY Lite creator (40 a day) loses posts on Pro.
  it("tells a legacy LITE creator that Pro posts fewer a day, and a new one nothing", () => {
    expect(PLAN_LIMITS.pro.postsPerDay).toBeLessThan(LEGACY_LITE_LIMITS.postsPerDay);
    expect(planUpgradeOffer("LITE", { liteLegacyLimits: true })?.losses).toEqual([
      `${PLAN_LIMITS.pro.postsPerDay} posts a day, down from ${LEGACY_LITE_LIMITS.postsPerDay}`,
    ]);
    expect(planUpgradeOffer("LITE")?.losses).toEqual([]);
  });

  it.each(["FREE", "PRO"] as const)("a %s creator's offer loses nothing", (plan) => {
    expect(planUpgradeOffer(plan)?.losses).toEqual([]);
  });
});
