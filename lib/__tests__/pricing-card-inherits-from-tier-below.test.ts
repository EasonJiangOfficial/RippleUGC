/**
 * A CARD MAY NOT RESTATE A ROW IT INHERITS.
 *
 * Owner, 2026-09-03, on the plan cards: *"There are too many items for Pro
 * and Max. Instead of restating everything that the previous plans have, they
 * should just say 'everything in Lite' or 'everything in Pro' and then
 * whatever is different, obviously list that."*
 *
 * ═══ THE TWO HALVES THAT ARE EASY TO GET WRONG ════════════════════════════
 * 1. A CHANGED NUMBER IS A DIFFERENCE. "UGC Deals" exists on all three tiers
 *    — 3 / 5 / Unlimited. Dropping it from Pro because Lite "already has UGC
 *    Deals" would leave "Everything in Lite, plus:" promising Lite's 3.
 * 2. AN ABSENCE IS NOT INHERITABLE. "Research agent" is `false` on Lite AND
 *    on Pro, so the pure delta rule would erase it from the Pro card and a
 *    creator comparing Pro against Max could not learn Pro still lacks it.
 *
 * Both are properties of `tierDeltaFeatures` / `tierDeltaBulletIndexes`, and
 * both are asserted here against the REAL tier data rather than a fixture, so
 * the day a limit stops differing the card stops repeating it on its own.
 *
 * ⬅️ 2026-10-21: the pre-V2 plans came back (owner: "Old plans exactly"),
 * and PRO posts 10 a day where LITE posts 40, so "Everything in Lite, plus:"
 * on PRO would promise PRO something it does not have. PRO therefore lists in
 * full, and MAX is the one card that says "Everything in Pro, plus:". The
 * Lite→Pro cases that stood here were rewritten one rung up; the delta rule
 * itself is unchanged.
 *
 * ⬅️ 2026-10-23: LITE is a sold plan again (owner: "make sure lite plan is
 * still a thing"). It is a THIRD card that inherits from nothing, for the same
 * reason PRO does. Plans no longer state a credit allotment (owner: "Don't
 * offer any credits."), so the cases that pinned "N credits a month for
 * editing" now pin "Video editing done for you".
 */
import { describe, expect, it } from "vitest";

import {
  NON_PHONE_POSTING_FEATURE,
  PLAN_FEATURES,
  type PlanFeature,
} from "@/lib/plan-features";
import {
  PLAN_LANDING_INCLUDED,
  SOLD_TIERS,
  TIER_BELOW,
  TIER_SHORT_NAME,
  tierDeltaBulletIndexes,
  tierDeltaFeatures,
  tierInheritLine,
  type SoldTier,
} from "@/lib/pricing-display";

/** The order `app/pricing/page.tsx` renders in. */
const includedTierCount = (f: PlanFeature) =>
  SOLD_TIERS.filter((t) => f[t] !== false).length;
const CARD_FEATURES = [...PLAN_FEATURES].sort(
  (a, b) => includedTierCount(b) - includedTierCount(a),
);

/** The tiers that inherit from one below them. LITE inherits from nothing. */
const INHERITING_TIERS = SOLD_TIERS.filter(
  (t) => TIER_BELOW[t] !== null,
) as readonly Exclude<SoldTier, "lite">[];

describe("the inheritance line", () => {
  // 2026-10-23: the new Lite (1 deal, 5 a day) is strictly below Pro (3, 20), so Pro inherits it again.
  it("only Lite has none — it is the entry tier and lists in full", () => {
    expect(INHERITING_TIERS).toEqual(["pro", "max"]);
    expect(tierInheritLine("lite")).toBeNull();
  });

  it("names the tier BELOW, in the owner's words", () => {
    expect(tierInheritLine("pro")).toBe("Everything in Lite, plus:");
    expect(tierInheritLine("max")).toBe("Everything in Pro, plus:");
  });

  it.each(INHERITING_TIERS)("%s: no em dash in the line", (tier) => {
    // __tests__/copy/no-emdash-ui.test.ts owns the rule; this is the local
    // reminder, because this string is built rather than written.
    expect(tierInheritLine(tier)).not.toMatch(/[—–]/);
  });

  it("uses the SHORT plan names, not the card headings", () => {
    // "Everything in Ripple Lite, plus:" is a different sentence from the one
    // the owner wrote.
    expect(Object.values(TIER_SHORT_NAME)).toEqual(["Lite", "Pro", "Max"]);
  });
});

describe("/pricing card rows are the delta from the tier below", () => {
  // 2026-10-23: Lite is the tier that inherits from nothing now.
  it("Lite keeps every row — it inherits from nothing", () => {
    expect(tierDeltaFeatures(CARD_FEATURES, "lite")).toEqual(CARD_FEATURES);
  });

  it.each(INHERITING_TIERS)(
    "%s: is genuinely SHORTER than the full table",
    (tier) => {
      expect(tierDeltaFeatures(CARD_FEATURES, tier).length).toBeLessThan(
        CARD_FEATURES.length,
      );
    },
  );

  it.each(INHERITING_TIERS)(
    "%s: restates no row whose value is identical to the tier below",
    (tier) => {
      const below = TIER_BELOW[tier]!;
      const repeated = tierDeltaFeatures(CARD_FEATURES, tier).filter(
        (f) => f[tier] === f[below] && f[tier] !== false,
      );
      expect(repeated.map((f) => f.name)).toEqual([]);
    },
  );

  it.each(INHERITING_TIERS)(
    "%s: keeps EVERY row whose value changed, including number-only changes",
    (tier) => {
      const below = TIER_BELOW[tier]!;
      const changed = CARD_FEATURES.filter(
        (f) => f[tier] !== f[below] || f[tier] === false,
      );
      expect(tierDeltaFeatures(CARD_FEATURES, tier)).toEqual(changed);
    },
  );

  it("Max states its own numbers for the rows Pro also has", () => {
    // The regression this whole change could have introduced: "everything in
    // Pro" silently implying Pro's caps.
    const names = tierDeltaFeatures(CARD_FEATURES, "max").map((f) => f.name);
    for (const row of PLAN_FEATURES) {
      if (row.max !== row.pro) expect(names).toContain(row.name);
    }
    expect(names).toContain("UGC Deals");
    expect(names).toContain(NON_PHONE_POSTING_FEATURE);
    expect(names).toContain("Daily view refreshes");
  });

  it.each(INHERITING_TIERS)(
    "%s: still shows the rows it LACKS, even when the tier below lacks them too",
    (tier) => {
      const absent = CARD_FEATURES.filter((f) => f[tier] === false);
      const shown = tierDeltaFeatures(CARD_FEATURES, tier);
      for (const f of absent) expect(shown).toContain(f);
    },
  );

  // Review UI-1 (2026-10-23): "Everything in Lite, plus:" on Pro is a promise,
  // so nothing Lite has may be missing on Pro.
  it("Pro has every row Lite has, so 'Everything in Lite' is true", () => {
    for (const f of PLAN_FEATURES) {
      if (f.lite !== false) expect(f.pro, f.name).not.toBe(false);
    }
  });

  it("Pro still shows the Research agent as an absence", () => {
    // Not vacuous: it is `false` on Lite AND on Pro, so it is exactly the row
    // a naive delta would erase.
    const research = PLAN_FEATURES.find((f) => f.name === "Research agent");
    expect(research?.lite).toBe(false);
    expect(research?.pro).toBe(false);
    expect(tierDeltaFeatures(CARD_FEATURES, "pro")).toContain(research);
  });

  it.each(SOLD_TIERS)("%s: every ✓ row still sits above every ✗ row", (tier) => {
    const rows = tierDeltaFeatures(CARD_FEATURES, tier);
    const lastIncluded = rows.reduce(
      (acc, f, i) => (f[tier] !== false ? i : acc),
      -1,
    );
    const firstExcluded = rows.findIndex((f) => f[tier] === false);
    if (firstExcluded === -1) return;
    expect(firstExcluded, tier).toBeGreaterThan(lastIncluded);
  });
});

describe("landing card bullets are the delta from the tier below", () => {
  const bullets = (tier: SoldTier) =>
    tierDeltaBulletIndexes(PLAN_LANDING_INCLUDED, tier).map(
      (i) => PLAN_LANDING_INCLUDED[tier][i],
    );

  // 2026-10-23: Lite is the entry tier again, so it is the one that keeps every bullet.
  it("Lite keeps every bullet", () => {
    expect(bullets("lite")).toEqual([...PLAN_LANDING_INCLUDED.lite]);
  });

  it.each(INHERITING_TIERS)("%s: repeats no bullet from the tier below", (tier) => {
    const below = new Set(PLAN_LANDING_INCLUDED[TIER_BELOW[tier]!]);
    for (const b of bullets(tier)) expect(below.has(b)).toBe(false);
  });

  it.each(INHERITING_TIERS)("%s: is shorter than it was", (tier) => {
    expect(bullets(tier).length).toBeLessThan(
      PLAN_LANDING_INCLUDED[tier].length,
    );
  });

  it.each(INHERITING_TIERS)(
    "%s: drops nothing that is not word-for-word inherited",
    (tier) => {
      const below = new Set(PLAN_LANDING_INCLUDED[TIER_BELOW[tier]!]);
      const kept = new Set(bullets(tier));
      for (const b of PLAN_LANDING_INCLUDED[tier]) {
        if (!below.has(b)) expect(kept.has(b)).toBe(true);
      }
    },
  );

  // 2026-10-23 ruling: Pro posts 20 a day ("up the pro to 20 posts a day").
  it("Pro states its numbers (owner, 2026-10-21 and 2026-10-23)", () => {
    const joined = bullets("pro").join(" | ");
    expect(joined).toContain("20 posts per day");
    expect(joined).toContain("3 UGC Deals");
    expect(joined).toContain("3 view refreshes per day");
    expect(joined).toContain("Video editing done for you");
    expect(joined).not.toMatch(/credit/i);
  });

  it("Max keeps its own numbers and its MAX-only features", () => {
    const joined = bullets("max").join(" | ");
    expect(joined).toContain("40 posts per day");
    expect(joined).toContain("10 UGC Deals");
    expect(joined).toContain("5 view refreshes per day");
    expect(joined).not.toMatch(/credit/i);
    expect(joined).toContain("AI research agent");
  });

  it("the shared software bullets are stated ONCE, on Pro", () => {
    // Not vacuous: assert they are genuinely on Pro before asserting Max does
    // not repeat them.
    for (const shared of [
      "Google Drive batch import",
      "Video inspiration scraper",
      "Video editing done for you",
    ]) {
      expect(PLAN_LANDING_INCLUDED.pro).toContain(shared);
      expect(PLAN_LANDING_INCLUDED.max).toContain(shared);
      expect(bullets("max")).not.toContain(shared);
    }
  });

  it("a bullet Max has and Pro does NOT is printed in Max's delta", () => {
    // The failure mode is silent: a bullet added to one list and not the
    // other just changes what "Everything in Pro, plus:" promises.
    const agent = "AI research agent";
    expect(PLAN_LANDING_INCLUDED.pro).not.toContain(agent);
    expect(PLAN_LANDING_INCLUDED.max).toContain(agent);
    expect(bullets("max")).toContain(agent);
  });
});
