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

// ⛔ SPEC CHANGE 2026-10-21 (owner: "disable the credits system except for
// editing"). Posting costs no credits, so every estimate is edits x EDIT and
// `postCredits` is always 0. The posting-rail cases this block used to pin
// (per-platform pricing, the coupled warm-up) described a charge that no
// longer exists and were replaced, not loosened.
describe("estimateCredits (editing only)", () => {
  it("prices edits through the ledger's own table, and posting at nothing", () => {
    const edit = priceCredits("EDIT");
    const e = estimateCredits(10, 4);
    expect(e.postCredits).toBe(0);
    expect(e.editCredits).toBe(4 * edit);
    expect(e.totalCredits).toBe(4 * edit);
  });

  it("posting alone costs nothing, at any fan-out", () => {
    for (const platforms of [1, 3, 4]) {
      expect(estimateCredits(10, 0, platforms).totalCredits).toBe(0);
    }
    expect(() => priceCredits("POST" as never)).toThrow();
  });

  it("clamps edited to videos", () => {
    const e = estimateCredits(3, 99);
    expect(e.edited).toBe(3);
    expect(e.totalCredits).toBe(3 * priceCredits("EDIT"));
  });

  it("clamps platforms to [1, MAX_PLATFORMS_PER_POST] and falls back to the default", () => {
    expect(estimateCredits(1, 0).platforms).toBe(DEFAULT_PLATFORM_COUNT);
    expect(estimateCredits(1, 0, 0).platforms).toBe(DEFAULT_PLATFORM_COUNT);
    expect(estimateCredits(1, 0, MAX_PLATFORMS_PER_POST + 5).platforms).toBe(MAX_PLATFORMS_PER_POST);
  });

  it("clamps to the slider ceiling and to non-negative integers", () => {
    expect(estimateCredits(MAX_VIDEOS_PER_MONTH + 1, 0).videos).toBe(MAX_VIDEOS_PER_MONTH);
    expect(estimateCredits(-5, -5).videos).toBe(0);
    expect(estimateCredits(-5, -5).totalCredits).toBe(0);
    expect(estimateCredits(2.7, 1.9).edited).toBe(1);
  });

  it("survives NaN / undefined rather than quoting NaN credits", () => {
    const e = estimateCredits(Number.NaN, Number.NaN);
    expect(e.totalCredits).toBe(0);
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
  describe("300 edits a month — the top of the ladder", () => {
    it("300 edited is covered by Agency", () => {
      const e = estimateCredits(300, 300);
      expect(e.totalCredits).toBe(300 * priceCredits("EDIT"));
      const pick = recommendPack(e.totalCredits);
      expect(pick?.id).toBe("agency");
      expect(pick!.credits).toBeGreaterThanOrEqual(e.totalCredits);
    });

    it("the Agency blurb counts edits, rounded down", () => {
      const agency = CREDIT_PACKS.find((p) => p.id === "agency")!;
      expect(agency.blurb).toBe(`${Math.floor(agency.credits / priceCredits("EDIT"))} edits from Ripple editors.`);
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
    const biggest = Math.max(...CREDIT_PACKS.map((p) => p.credits));
    expect(estimateCredits(MAX_VIDEOS_PER_MONTH, MAX_VIDEOS_PER_MONTH).totalCredits).toBeGreaterThan(biggest);
  });

  it("pack sizes ascend, so 'smallest that covers' is well defined", () => {
    const sizes = CREDIT_PACKS.map((p) => p.credits);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
    expect(new Set(sizes).size).toBe(sizes.length);
  });

  it("pack blurbs agree with the slider (estimateCredits) and name edits only", () => {
    for (const pack of CREDIT_PACKS) {
      let edits = 0;
      while (edits < MAX_VIDEOS_PER_MONTH && estimateCredits(edits + 1, edits + 1).totalCredits <= pack.credits) edits++;
      expect(edits).toBeLessThan(MAX_VIDEOS_PER_MONTH);
      expect(pack.blurb).toBe(`${edits} ${edits === 1 ? "edit" : "edits"} from Ripple editors.`);
      expect(pack.blurb).not.toMatch(/post|premium|boost|platform/i);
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
