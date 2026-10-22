/**
 * THE PLAN RECOMMENDER MAY NOT KNOW A SINGLE PRICE OR CAP OF ITS OWN.
 *
 * THE BUG THIS GUARD EXISTS FOR. A recommender is the one surface where a
 * typed number is invisible until it costs money. `if (edits * 4 > 90)` reads
 * fine, passes review, and quietly becomes wrong the day `EDIT` is repriced or
 * PRO's allotment moves — and the SYMPTOM is not a crash, it is a creator sold
 * the wrong plan. The ledger keeps charging the real rate; only the promise on
 * the pricing page goes stale. Nothing fails. Nobody notices.
 *
 * So `components/pricing/flow/recommend.ts` must derive EVERY rate and EVERY
 * limit from the modules the product actually bills and routes from:
 *
 *   lib/credits/rates.ts          EDIT (reached through packs.ts, never
 *                                 called raw)
 *   lib/plan-features.ts          deal caps and posts/day
 *   lib/credits/plans.ts          monthly included credits
 *   lib/editor/lite-editing-lock.ts  which plans include editing
 *                                 (`EDITING_UNLOCKED_PLANS`)
 *   lib/credits/packs.ts          the estimator and the top-up ladder
 *
 * ⚠️ THIS IS A GUARD ON ONE FILE, ON PURPOSE. Scanning the whole flow for
 * "the number 4" would be noise: `screens.tsx` is full of legitimate minute
 * presets and `grid-cols-2`, and a guard that cries wolf gets deleted. The
 * DERIVATION lives in exactly one file, so that is the file that must be
 * clean — and `screens.tsx` is held to the narrower rule below instead: its
 * deal chips must be read from `PLAN_LIMITS`.
 *
 * ⚠️ NORMALISED, COMMENT-STRIPPED SCAN — same reasoning as
 * `__tests__/radius-vocabulary-guard.test.ts`. The docblocks in `recommend.ts`
 * NAME the numbers they refuse to type ("EDIT = 4", "0.5 per platform"), and
 * matching raw source would fail on the explanation rather than on the code.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./design/strip-comments";

import { PLAN_LIMITS } from "@/lib/plan-features";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";

const read = (rel: string) =>
  stripComments(readFileSync(join(process.cwd(), rel), "utf8"));

const RECOMMENDER = "components/pricing/flow/recommend.ts";

/**
 * The only bare numbers a derivation file may spell out. 0, 1 and 2 are
 * arithmetic identities — a floor, a step, a pair — and carry no product
 * meaning that can go stale.
 */
const ALLOWED_LITERALS = new Set(["0", "1", "2"]);

describe("the recommender derives every rate and limit", () => {
  const source = read(RECOMMENDER);

  it("imports each canonical module rather than restating it", () => {
    // `@/lib/plan/boosted-campaigns` left this list 2026-10-21: boosted deals
    // no longer exist, so the recommender has no boosted figure to read.
    // `@/lib/plan/publish-routing` gave way to the editing-plans module the
    // same day: with boosted posting gone, publish routing no longer decides
    // who may use the editors; EDITING_UNLOCKED_PLANS does (owner: editors
    // "only availbe on max and pro plan unless assigned an editor").
    for (const module of [
      "@/lib/editor/lite-editing-lock",
      "@/lib/plan-features",
      "@/lib/credits/plans",
      "@/lib/credits/packs",
      "@/lib/landing/earnings-flow",
      "@/lib/pricing-display",
    ]) {
      expect(source, `${RECOMMENDER} must import ${module}`).toContain(module);
    }
  });

  it("contains no numeric literal beyond 0, 1 and 2", () => {
    // Strings are excluded first: `"pro"`/`"EXTERNAL_HANDOFF"` are tokens, not
    // quantities, and a digit inside one is not a magic number.
    const withoutStrings = source
      .replace(/"(?:[^"\\]|\\.)*"/g, '""')
      .replace(/'(?:[^'\\]|\\.)*'/g, "''")
      .replace(/`(?:[^`\\]|\\.)*`/g, "``");
    const found = [...withoutStrings.matchAll(/(?<![\w.$])\d[\d_.]*/g)]
      .map((m) => m[0])
      .filter((n) => !ALLOWED_LITERALS.has(n));
    expect(
      found,
      `${RECOMMENDER} spells out ${found.join(", ")}. Every rate and limit ` +
        `must be imported; see this file's docblock for where each one lives.`,
    ).toEqual([]);
  });

  it("does not re-price an action itself — pricing goes through packs.ts", () => {
    // ⛔ `priceCredits("EDIT")` here would be correct arithmetic in the wrong
    // place: the ESTIMATE and the CHARGE must share one call site, which is
    // `estimateCreditsFor`. Two callers of the rate table is how the quote and
    // the charge start disagreeing.
    expect(source).not.toContain("priceCredits");
  });
});

describe("the values it would have typed are the ones the product bills", () => {
  /*
   * These are not assertions about the recommender's code — they are the
   * evidence that the constants it imports are the real ones, so a future
   * reader can see WHICH numbers the guard above is protecting. If one of
   * these ever changes, nothing here fails: they are read, not typed.
   */
  it("names the live rates and caps in one place, for the record", () => {
    // 2026-10-21: credits are for editing only and the sold tiers are Pro and
    // Max again, so the record names EDIT and the two sold tiers' caps.
    expect(priceCredits("EDIT")).toBeGreaterThan(0);
    expect(PLAN_LIMITS.pro.postsPerDay).toBeGreaterThan(0);
    expect(PLAN_LIMITS.max.campaigns).toBeGreaterThan(
      PLAN_LIMITS.pro.campaigns,
    );
    expect(MONTHLY_CREDIT_ALLOTMENT.MAX).toBeGreaterThan(
      MONTHLY_CREDIT_ALLOTMENT.PRO,
    );
  });
});

describe("the plan chapter's own presets are read, not typed", () => {
  it("derives the UGC-deal chips from PLAN_LIMITS", () => {
    // The deal question offers preset answers, and a preset that advertises a
    // cap the product no longer sells is the same defect in a smaller box.
    const source = read("components/pricing/flow/screens.tsx");
    const dealsScreen = source.slice(
      source.indexOf('id: "deals"'),
      source.indexOf('id: "deals"') + 900,
    );
    // 2026-10-21: LITE is off sale, so the chips read the two sold caps.
    expect(dealsScreen).toContain("PLAN_LIMITS.pro.campaigns");
    expect(dealsScreen).toContain("PLAN_LIMITS.max.campaigns");
  });

  it("derives the plan chapter's slider bounds from NEED_LIMITS", () => {
    /*
     * ⬅️ `posted` DROPPED FROM THIS LIST 2026-09-04, WITH ITS SCREEN. It asked
     * the volume a second time and opened on the DEFAULT day, so a visitor who
     * answered ten a day and left the slider alone had a form that believed
     * five (owner: *"initially in the form I said I can make 10 but its saying
     * 5 without ripple? this is a bug"*). It is derived from the volume answer
     * now — `derivePosted`, components/pricing/flow/recommend.ts — and the
     * bound that matters for it is asserted there instead.
     */
    const source = read("components/pricing/flow/screens.tsx");
    // `boosted` left this list 2026-10-21 with its screen.
    for (const need of ["edited"]) {
      expect(source).toContain(`NEED_LIMITS.${need}.min`);
      expect(source).toContain(`NEED_LIMITS.${need}.max`);
    }
    expect(source).not.toContain('id: "posted"');
    // ⛔ AND THE DERIVATION IS STILL BOUNDED BY THE SAME TABLE, not by a
    // literal that could outrun what /credits sizes against.
    expect(read("components/pricing/flow/recommend.ts")).toContain(
      "NEED_LIMITS.posted.max",
    );
  });
});
