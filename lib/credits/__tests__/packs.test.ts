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

  it("defaults to the measured median platform fan-out (3) when no count is given", () => {
    expect(estimateCredits(1, 0).platforms).toBe(3);
    expect(estimateCredits(1, 0).platforms).toBe(DEFAULT_PLATFORM_COUNT);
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
    // Studio. "We can't help you" is the wrong answer — packs stack.
    expect(recommendPack(10_000)?.id).toBe("studio");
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
      let posts = 0;
      while (estimateCredits(posts + 1, 0).totalCredits <= pack.credits) posts++;
      let combos = 0;
      while (estimateCredits(combos + 1, combos + 1).totalCredits <= pack.credits) combos++;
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
