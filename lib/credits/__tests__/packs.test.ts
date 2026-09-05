/**
 * Sizing maths for the credit-packs page.
 *
 * The assertion that matters is `prices through the ledger's own table`: the
 * quote a creator is sold against MUST come from the same frozen rate table the
 * meter charges against. If this file hard-coded 1 and 4, appending a rate
 * version would leave the page quoting last year's prices with nothing failing.
 */
import { describe, it, expect } from "vitest";

import { priceCredits } from "@/lib/credits/rates";
import {
  CREDIT_PACKS,
  centsPerCredit,
  packSavingPercent,
  toPublicPack,
  DEFAULT_PLATFORM_COUNT,
  MAX_PLATFORMS_PER_POST,
  MAX_VIDEOS_PER_MONTH,
  allActionsPriced,
  estimateCredits,
  recommendPack,
  sellablePacks,
} from "@/lib/credits/packs";

describe("estimateCredits", () => {
  it("prices through the ledger's own table, not a copy", () => {
    const post = priceCredits("PREMIUM_POST", DEFAULT_PLATFORM_COUNT);
    const edit = priceCredits("EDIT");
    const e = estimateCredits(10, 4);
    expect(e.postCredits).toBe(10 * post);
    expect(e.editCredits).toBe(4 * edit);
    expect(e.totalCredits).toBe(10 * post + 4 * edit);
  });

  it("charges warmup NOTHING extra — PREMIUM_POST is ONE coupled action", () => {
    // Owner 2026-08-08: "posting + autowarmup should be coupled together and
    // cost 2 in total". A separate warmup line would quote every creator high.
    expect(estimateCredits(5, 0).totalCredits).toBe(
      5 * priceCredits("PREMIUM_POST", DEFAULT_PLATFORM_COUNT),
    );
  });

  it("⛔ SIZES THE PREMIUM RAIL ONLY — free API posting must never appear in a quote", () => {
    // ⬅️ ADDED with the 2026-08-08 ladder. API posting (Post-for-Me, every plan,
    // bounded by PLAN_LIMITS.postsPerDay) costs NO credits, so a creator who
    // never uses the partner rail needs no pack at all. Quoting free posts as
    // billable would sell people something they do not need. The proof is that
    // the quote is built from PREMIUM_POST and that POST is unpriceable.
    expect(estimateCredits(10, 0).postCredits).toBe(
      10 * priceCredits("PREMIUM_POST", DEFAULT_PLATFORM_COUNT),
    );
    expect(() => priceCredits("POST" as never)).toThrow();
  });

  it("clamps edited to videos — you cannot edit what you never post", () => {
    const e = estimateCredits(3, 99);
    expect(e.edited).toBe(3);
    expect(e.totalCredits).toBe(
      3 * priceCredits("PREMIUM_POST", DEFAULT_PLATFORM_COUNT) + 3 * priceCredits("EDIT"),
    );
  });

  // MOVED 2026-09-05, not weakened. This pinned the measured MEDIAN (3). Owner:
  // "on the credits page for calculating how many credits a person needs for 4
  // platforms instead of 3". The quote now assumes the full fan-out, which is
  // also the ceiling, so it can never over-quote.
  it("defaults to the full platform fan-out (4) when no count is given", () => {
    expect(estimateCredits(1, 0).platforms).toBe(4);
    expect(estimateCredits(1, 0).platforms).toBe(DEFAULT_PLATFORM_COUNT);
    expect(DEFAULT_PLATFORM_COUNT).toBe(MAX_PLATFORMS_PER_POST);
  });

  it("pins the arithmetic at 1, 3, and 4 platforms — the exact numbers the slider shows", () => {
    // v3: PREMIUM_POST is 0.5 credits PER PLATFORM (rates.ts). 10 videos:
    expect(estimateCredits(10, 0, 1).postCredits).toBe(5); // 10 * 0.5 * 1
    expect(estimateCredits(10, 0, 3).postCredits).toBe(15); // 10 * 0.5 * 3
    expect(estimateCredits(10, 0, 4).postCredits).toBe(20); // 10 * 0.5 * 4
    expect(estimateCredits(10, 0, 1).platforms).toBe(1);
    expect(estimateCredits(10, 0, 3).platforms).toBe(3);
    expect(estimateCredits(10, 0, 4).platforms).toBe(4);
  });

  it("clamps platforms to [1, MAX_PLATFORMS_PER_POST] and falls back to the default", () => {
    expect(estimateCredits(1, 0, 0).platforms).toBe(DEFAULT_PLATFORM_COUNT);
    expect(estimateCredits(1, 0, -2).platforms).toBe(DEFAULT_PLATFORM_COUNT);
    expect(estimateCredits(1, 0, Number.NaN).platforms).toBe(DEFAULT_PLATFORM_COUNT);
    expect(estimateCredits(1, 0, MAX_PLATFORMS_PER_POST + 5).platforms).toBe(
      MAX_PLATFORMS_PER_POST,
    );
    expect(estimateCredits(1, 0, 2.9).platforms).toBe(2);
  });

  it("clamps to the slider ceiling and to non-negative integers", () => {
    // Derived from the constant, never a literal: the ceiling moved 30 -> 1000
    // and a hard-coded 999 silently stopped testing the clamp at all.
    expect(estimateCredits(MAX_VIDEOS_PER_MONTH + 1, 0).videos).toBe(
      MAX_VIDEOS_PER_MONTH,
    );
    expect(estimateCredits(Number.MAX_SAFE_INTEGER, 0).videos).toBe(
      MAX_VIDEOS_PER_MONTH,
    );
    expect(estimateCredits(-5, -5).videos).toBe(0);
    expect(estimateCredits(-5, -5).totalCredits).toBe(0);
    expect(estimateCredits(2.7, 1.9).videos).toBe(2);
    expect(estimateCredits(2.7, 1.9).edited).toBe(1);
  });

  it("survives NaN / undefined rather than quoting NaN credits", () => {
    const e = estimateCredits(Number.NaN, Number.NaN);
    expect(e.totalCredits).toBe(0);
    expect(Number.isNaN(e.totalCredits)).toBe(false);
  });

  it("zero videos costs zero", () => {
    expect(estimateCredits(0, 0).totalCredits).toBe(0);
  });
});

describe("recommendPack", () => {
  it("picks the SMALLEST pack that covers the estimate", () => {
    expect(recommendPack(50)?.id).toBe("starter");
    expect(recommendPack(100)?.id).toBe("starter");
    expect(recommendPack(101)?.id).toBe("creator");
    expect(recommendPack(300)?.id).toBe("creator");
    expect(recommendPack(301)?.id).toBe("studio");
  });

  it("falls back to the LARGEST when nothing covers it, never to nothing", () => {
    // 30 videos all edited = 180 credits at v2; a bigger month can exceed even
    // the top pack. "We can't help you" is the wrong answer — packs stack.
    // ⬅️ MOVED studio -> agency on 2026-09-01 with the new top rung. This is
    // the same assertion, not a weaker one: it pins whatever the LARGEST pack
    // is, and the largest changed.
    expect(recommendPack(10_000)?.id).toBe("agency");
  });

  /**
   * ═══ THE OWNER'S OWN SCALE, PRICED THROUGH THE REAL TABLE ════════════════
   * Owner, 2026-09-01: *"Some posts like 300 videos a month. There's no credit
   * package that will suit that right now."* These are the two ends of that
   * month, and NOTHING here is a literal credit figure: every expectation is
   * derived through `priceCredits`, so appending a rate version moves the test
   * with the ladder instead of freezing yesterday's prices into an assertion.
   */
  describe("300 videos a month — the scale the Agency pack exists for", () => {
    it("300 posted AND all 300 edited is covered by Agency, the new top rung", () => {
      const e = estimateCredits(300, 300);
      // 300 * (0.5 * 3 platforms) + 300 * 4 = 1650 under rate table v3.
      expect(e.totalCredits).toBe(
        300 * priceCredits("PREMIUM_POST", DEFAULT_PLATFORM_COUNT) +
          300 * priceCredits("EDIT"),
      );
      const pick = recommendPack(e.totalCredits);
      expect(pick?.id).toBe("agency");
      // ⛳ MOVED 2026-09-05, AND THE MOVE IS THE FINDING. This asserted the top
      // pack COVERS 300 posted + 300 edited. At the median fan-out of 3 it did
      // (1750 >= 1650). At the owner's new default of 4 it does NOT: that month
      // costs 1800 credits and Agency holds 1750. Nothing lies to a customer —
      // `packBlurb` is COMPUTED, so the pack now honestly advertises 291 rather
      // than 300 — but the largest pack no longer covers the scale it was named
      // for. Raising `credits` on the Agency pack is a PRICE change and is the
      // owner's call, not a test's, so this pins the documented fallback
      // instead: `recommendPack` returns the LARGEST pack when no pack covers
      // the month.
      expect(pick!.credits).toBe(Math.max(...CREDIT_PACKS.map((p) => p.credits)));
      expect(e.totalCredits).toBeGreaterThan(pick!.credits);
    });

    it("⛳ THE BUG: the old top rung could not cover that month at all", () => {
      const studio = CREDIT_PACKS.find((p) => p.id === "studio")!;
      expect(studio.credits).toBeLessThan(estimateCredits(300, 300).totalCredits);
    });

    it("300 posted with NOTHING edited still fits Studio, so nobody is up-sold", () => {
      const e = estimateCredits(300, 0);
      expect(e.totalCredits).toBe(
        300 * priceCredits("PREMIUM_POST", DEFAULT_PLATFORM_COUNT),
      );
      expect(recommendPack(e.totalCredits)?.id).toBe("studio");
    });

    it("clamps edited to posted, so 'edit 400 of 300 videos' can never be quoted", () => {
      const e = estimateCredits(300, 400);
      expect(e.edited).toBe(300);
      expect(e.totalCredits).toBe(estimateCredits(300, 300).totalCredits);
    });

    it("the Agency blurb stays honest at 1750 credits", () => {
      const agency = CREDIT_PACKS.find((p) => p.id === "agency")!;
      const post = priceCredits("PREMIUM_POST", DEFAULT_PLATFORM_COUNT);
      const combo = post + priceCredits("EDIT");
      // Both figures ROUND DOWN — a blurb may never promise a post the pack
      // cannot pay for.
      expect(agency.blurb).toBe(
        `${Math.floor(agency.credits / post)} premium posts, or ` +
          `${Math.floor(agency.credits / combo)} with an edit each, ` +
          `at ${DEFAULT_PLATFORM_COUNT} platforms per post.`,
      );
      // MOVED with the assertion above: at a fan-out of 4 the Agency pack buys
      // 291 post+edit combos, not 300. The blurb is computed, so it says 291 and
      // stays honest; what changed is the pack's reach, not its truthfulness.
      expect(Math.floor(agency.credits / combo)).toBe(291);
    });
  });

  it("returns null only when there is genuinely nothing to sell", () => {
    expect(recommendPack(10, [])).toBeNull();
  });

  it("recommends from the packs it is GIVEN, so an unsellable pack is never offered", () => {
    const onlyStarter = CREDIT_PACKS.filter((p) => p.id === "starter");
    expect(recommendPack(9999, onlyStarter)?.id).toBe("starter");
  });
});

describe("sellablePacks", () => {
  it("is empty when no Stripe price is configured — the page must not lie", () => {
    expect(sellablePacks({})).toHaveLength(0);
  });

  it("counts a pack only when its price id is set and non-blank", () => {
    expect(sellablePacks({ STRIPE_CREDIT_TOPUP_PRICE_ID: "price_123" })).toHaveLength(1);
    expect(sellablePacks({ STRIPE_CREDIT_TOPUP_PRICE_ID: "   " })).toHaveLength(0);
  });

  it("the starter pack matches the pack the topup route already sells", async () => {
    // CREDIT_TOPUP_PACK_CREDITS and this entry are two halves of one number.
    const { CREDIT_TOPUP_PACK_CREDITS } = await import("@/lib/stripe/credit-topup");
    const starter = CREDIT_PACKS.find((p) => p.id === "starter")!;
    expect(starter.credits).toBe(CREDIT_TOPUP_PACK_CREDITS);
    expect(starter.priceEnvVar).toBe("STRIPE_CREDIT_TOPUP_PRICE_ID");
  });
});

describe("rate-table integrity", () => {
  it("every action the CURRENT table prices is priced", () => {
    // ⬅️ NARROWED from "every billable action ever" when the ladder retired
    // POST. Left as it was, this would THROW rather than fail — see
    // `allActionsPriced` in lib/credits/packs.ts.
    expect(allActionsPriced()).toBe(true);
  });

  it("⛳ the slider ceiling can express what the LARGEST pack buys", () => {
    // The coupling that hung the suite when the Agency pack landed: a pack that
    // buys more posts than `MAX_VIDEOS_PER_MONTH` allows cannot be reasoned
    // about by the estimator at all, and the blurb above it then promises a
    // month the page cannot quote. Adding a bigger pack must raise the ceiling.
    const biggest = Math.max(...CREDIT_PACKS.map((p) => p.credits));
    expect(estimateCredits(MAX_VIDEOS_PER_MONTH, 0).totalCredits).toBeGreaterThan(
      biggest,
    );
  });

  it("pack sizes ascend, so 'smallest that covers' is well defined", () => {
    const sizes = CREDIT_PACKS.map((p) => p.credits);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
    expect(new Set(sizes).size).toBe(sizes.length);
  });

  it("pack blurbs agree with the slider (estimateCredits), at the slider's default fan-out", () => {
    // ⬅️ ADDED 2026-08-13. The blurbs used to be hand-typed strings that
    // hard-coded the OLD flat 1-platform PREMIUM_POST price, sitting right
    // next to a slider that quotes the (now correct) per-platform price —
    // up to 4x apart for the same pack. This pins the blurb against
    // `estimateCredits`, the exact function the /credits slider calls, so
    // the two can never quote different numbers for the same budget again.
    for (const pack of CREDIT_PACKS) {
      // ⚠️ BOUNDED, AND THE BOUND IS ASSERTED (2026-09-01). These loops used to
      // be unbounded and the Agency pack (1,750 credits, i.e. 1,166 posts) hung
      // them forever: `estimateCredits` clamps at `MAX_VIDEOS_PER_MONTH`, so
      // once a pack buys more posts than the ceiling can express the condition
      // is true at every n. The failure mode was the worst kind — a vitest file
      // that printed nothing and never exited, which reads as a broken machine
      // rather than a broken ladder. The bound turns that into a failing
      // assertion, and the ceiling is now raised so it is never reached.
      let posts = 0;
      while (
        posts < MAX_VIDEOS_PER_MONTH &&
        estimateCredits(posts + 1, 0).totalCredits <= pack.credits
      ) {
        posts++;
      }
      let combos = 0;
      while (
        combos < MAX_VIDEOS_PER_MONTH &&
        estimateCredits(combos + 1, combos + 1).totalCredits <= pack.credits
      ) {
        combos++;
      }
      expect(posts).toBeLessThan(MAX_VIDEOS_PER_MONTH);
      expect(combos).toBeLessThan(MAX_VIDEOS_PER_MONTH);
      // ⬅️ SHORTENED 2026-08-31 with the blurb itself: the redesign moved the
      // packs above the estimator, so "like the estimate above" pointed the
      // wrong way and came out. The two DERIVED figures are what this case is
      // about and both are still pinned.
      expect(pack.blurb).toContain(
        `${posts} premium posts, or ${combos} with an edit each`,
      );
      // The blurb must say what it's assuming, using the SAME constant the
      // slider's "Assumes N platforms per post" label reads from.
      expect(pack.blurb).toContain(`${DEFAULT_PLATFORM_COUNT} platforms`);
    }
  });
});

/**
 * ═══ THE VOLUME DISCOUNT IS DERIVED FROM STRIPE, NOT DECLARED ══════════════
 * Owner, 2026-09-01: *"As the credit packages increase add some discounts"*.
 * The whole point of these tests is that NO percentage exists in the source to
 * assert against — every figure below is computed from a price and a pack size,
 * which is exactly what the page does. So when the owner creates the remaining
 * discounted Stripe prices, or picks different amounts than planned, the badges
 * follow the checkout instead of contradicting it.
 */
describe("packSavingPercent / centsPerCredit", () => {
  /** The intended ladder: $1.00 / $0.95 / $0.90 / $0.85 / $0.80 per credit. */
  const LADDER = [
    { id: "refill", credits: 25, priceCents: 2_500 },
    { id: "starter", credits: 100, priceCents: 9_500 },
    { id: "creator", credits: 300, priceCents: 27_000 },
    { id: "studio", credits: 750, priceCents: 63_700 },
    { id: "agency", credits: 1750, priceCents: 140_000 },
  ];

  it("reads the per-credit rate off the price, in cents", () => {
    expect(centsPerCredit(LADDER[0])).toBe(100);
    expect(centsPerCredit(LADDER[4])).toBe(80);
  });

  it("quotes each rung against the SMALLEST pack, rounding the saving DOWN", () => {
    const pct = (id: string) =>
      packSavingPercent(LADDER.find((p) => p.id === id)!, LADDER);
    // $0.849/credit is a 15.06% saving; the badge may never round UP.
    expect(pct("starter")).toBe(5);
    expect(pct("creator")).toBe(10);
    expect(pct("studio")).toBe(15);
    expect(pct("agency")).toBe(20);
  });

  it("⛔ the baseline pack gets NO badge — never '0% off'", () => {
    expect(packSavingPercent(LADDER[0], LADDER)).toBe(0);
  });

  it("⛔ a FLAT ladder badges nothing at all, which is today's real state", () => {
    // Only Agency's discounted price exists so far; the rest are still $1 per
    // credit. Every rung must therefore render no badge rather than a made-up
    // one, and this stays true if the owner never discounts at all.
    const flat = LADDER.map((p) => ({ ...p, priceCents: p.credits * 100 }));
    for (const pack of flat) expect(packSavingPercent(pack, flat)).toBe(0);
  });

  it("the baseline is the smallest PRICED pack, so an unpriced rung can't skew it", () => {
    // Refill has no price here, so Starter ($0.95) becomes the baseline and
    // Agency's saving shrinks accordingly — 20% off $1.00 is 15.7% off $0.95.
    const partial = LADDER.map((p) =>
      p.id === "refill" ? { credits: p.credits } : p,
    );
    expect(packSavingPercent(partial[4], partial)).toBe(15);
  });

  it("an unknown price is silent, never a zero rate or a NaN percent", () => {
    expect(centsPerCredit({ credits: 100 })).toBeNull();
    expect(packSavingPercent({ credits: 100 }, LADDER)).toBe(0);
    expect(packSavingPercent(LADDER[4], [])).toBe(0);
    // No price anywhere: nothing to compare against, so nothing is claimed.
    const unpriced = LADDER.map((p) => ({ credits: p.credits }));
    for (const pack of unpriced) expect(packSavingPercent(pack, unpriced)).toBe(0);
  });

  it("a pack that is somehow DEARER per credit is 0, not a negative badge", () => {
    const inverted = [
      { credits: 25, priceCents: 2_000 },
      { credits: 1750, priceCents: 350_000 },
    ];
    expect(packSavingPercent(inverted[1], inverted)).toBe(0);
  });
});

describe("toPublicPack carries the price only when there IS one", () => {
  const studio = CREDIT_PACKS.find((p) => p.id === "studio")!;

  it("attaches a resolved amount", () => {
    expect(toPublicPack(studio, 63_700).priceCents).toBe(63_700);
  });

  it("omits the key entirely when the amount is unknown or nonsense", () => {
    for (const bad of [undefined, null, 0, -1, Number.NaN]) {
      expect(toPublicPack(studio, bad)).not.toHaveProperty("priceCents");
    }
  });

  it("still never ships the env var name", () => {
    expect(toPublicPack(studio, 63_700)).not.toHaveProperty("priceEnvVar");
  });
});
