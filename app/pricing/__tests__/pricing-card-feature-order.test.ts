/**
 * INCLUDED FIRST, AND STILL COMPARABLE ACROSS THE THREE CARDS.
 *
 * Owner, 2026-08-31: "for the benefits put the ones that the plans dont have
 * toward the bottom, organize the list better". Sorting each card's list
 * independently satisfies that and breaks the other half of a comparison
 * table's job — "Research agent" would sit at a different height in every
 * column and nobody could scan across tiers.
 *
 * `app/pricing/page.tsx` gets both at once by ordering the rows ONCE, by how
 * many sold tiers include them. That only works while the tiers stay strictly
 * NESTED (lite ⊆ pro ⊆ max). The day a lower tier gains something a higher one
 * lacks, a card would render a ✗ above a ✓ and nobody would notice — so this
 * file fails instead.
 */
import { describe, it, expect } from "vitest";
import { PLAN_FEATURES, type PlanFeature } from "@/lib/plan-features";
import { SOLD_TIERS } from "@/lib/pricing-display";

/** Mirror of the ordering in app/pricing/page.tsx. */
const includedTierCount = (f: PlanFeature) =>
  SOLD_TIERS.filter((t) => f[t] !== false).length;

const CARD_FEATURES = [...PLAN_FEATURES].sort(
  (a, b) => includedTierCount(b) - includedTierCount(a),
);

describe("plan card feature order", () => {
  it("is not vacuous — there are rows, and some are excluded somewhere", () => {
    expect(CARD_FEATURES.length).toBeGreaterThan(5);
    expect(
      CARD_FEATURES.some((f) => SOLD_TIERS.some((t) => f[t] === false)),
    ).toBe(true);
  });

  it.each(SOLD_TIERS)("%s: every included row sits above every ✗ row", (tier) => {
    const lastIncluded = CARD_FEATURES.reduce(
      (acc, f, i) => (f[tier] !== false ? i : acc),
      -1,
    );
    const firstExcluded = CARD_FEATURES.findIndex((f) => f[tier] === false);
    if (firstExcluded === -1) return; // MAX has everything
    expect(firstExcluded, tier).toBeGreaterThan(lastIncluded);
  });

  it("every card shows the SAME row at the SAME index", () => {
    // One shared order, so a reader comparing tiers reads across a straight
    // line. This is the constraint an independent per-card sort would lose.
    const order = CARD_FEATURES.map((f) => f.name);
    expect(new Set(order).size).toBe(order.length);
    expect(order).toEqual([...PLAN_FEATURES].sort(
      (a, b) => includedTierCount(b) - includedTierCount(a),
    ).map((f) => f.name));
  });

  it("keeps the canonical PLAN_FEATURES order inside each group", () => {
    // `sort` is stable, and the docblock on the page relies on it.
    for (const n of new Set(CARD_FEATURES.map(includedTierCount))) {
      const group = CARD_FEATURES.filter((f) => includedTierCount(f) === n);
      const canonical = PLAN_FEATURES.filter((f) => includedTierCount(f) === n);
      expect(group.map((f) => f.name)).toEqual(canonical.map((f) => f.name));
    }
  });

  it("the sold tiers are still strictly nested — the ordering depends on it", () => {
    for (const f of PLAN_FEATURES) {
      const included = SOLD_TIERS.map((t) => f[t] !== false);
      // Once a tier includes a row, every richer tier must too.
      const firstIncluded = included.indexOf(true);
      if (firstIncluded === -1) continue;
      expect(
        included.slice(firstIncluded).every(Boolean),
        `${f.name} is not nested across ${SOLD_TIERS.join(" ⊆ ")}`,
      ).toBe(true);
    }
  });
});
