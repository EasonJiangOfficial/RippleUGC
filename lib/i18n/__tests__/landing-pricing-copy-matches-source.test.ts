/**
 * THE `plan.*` / `trial.*` KEYS ARE A COPY OF PROSE THAT LIVES SOMEWHERE ELSE,
 * AND THIS TEST IS THE PRICE OF THAT COPY.
 *
 * ═══ WHAT IS ACTUALLY BEING DEFENDED ══════════════════════════════════════
 * `lib/pricing-display.ts`, `lib/plan-features.ts` and `app/trial-copy.ts`
 * export the plan taglines, the feature bullets, the two-rails sentence and
 * the trial sentences. THREE surfaces render them: `/` (the landing page),
 * `/pricing` and `/pricing/decide`. Only the landing page is translated, so
 * only the landing page reads them out of the i18n catalogue — the other two
 * still read the modules directly.
 *
 * That is a duplication, and duplicated prose drifts. Somebody edits
 * `PLAN_CARD_TAGLINES.lite` for `/pricing`, the landing page keeps rendering
 * the old sentence out of `lib/i18n/en/landing/pricing.ts`, and the product
 * now makes two different promises about the same tier with nothing failing.
 * A pricing page that contradicts itself is the exact bug `app/trial-copy.ts`
 * was written to end (five hand-typed trial claims, three of them wrong).
 *
 * ═══ THE RULE ═════════════════════════════════════════════════════════════
 * The MODULE is the source of truth. The catalogue is a TRANSLATION of it.
 * Every English value mirrored into `landingPricing` must be byte-identical
 * to what the module exports, once the `{token}`s are resolved against the
 * same constants the module interpolated. Changing one without the other is
 * a bug, and it fails here rather than on the page.
 *
 * ⚠️ THIS TEST DOES NOT SAY WHICH SIDE IS WRONG. If it fails because the copy
 * was deliberately reworded, the fix is to carry the new sentence into the
 * catalogue (and into the four translations, or delete their stale key so it
 * falls back to English). If it fails because somebody edited the catalogue
 * to "fix" a landing sentence, the fix is to edit the MODULE instead, so
 * `/pricing` gets the correction too.
 *
 * ⛔ IT DELIBERATELY DOES NOT CHECK THE `flow.*` / `badge.*` KEYS. Those were
 * EXTRACTED from `EarningsFlow.tsx` and `PlanEarningsBadge.tsx` — the
 * catalogue is their only home now, so there is no second copy to drift from.
 */
import { describe, expect, it } from "vitest";

import { landingPricing } from "@/lib/i18n/en/landing/pricing";
import { interpolate } from "@/lib/i18n/catalogue";
import {
  PLAN_CARD_TAGLINES,
  PLAN_LANDING_INCLUDED,
  PLAN_LANDING_NOT_INCLUDED_LITE,
  PLAN_LANDING_NOT_INCLUDED_PRO,
  PLAN_RAILS_SUMMARY,
  SOLD_TIERS,
  TIER_BELOW,
  TIER_SHORT_NAME,
  tierInheritLine,
  type SoldTier,
} from "@/lib/pricing-display";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import {
  BOOSTED_CAMPAIGN_CEILING,
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  INCLUDED_BOOSTED_CAMPAIGNS,
} from "@/lib/plan/boosted-campaigns";
import { PLAN_LIMITS } from "@/lib/plan-features";
import {
  TRIAL_FREE_POSTS,
  TRIAL_INCLUDES_SENTENCE,
  TRIAL_LIMIT_SENTENCE,
  TRIAL_SHORT_LABEL,
  TRIAL_TOTAL_DAYS,
} from "@/app/trial-copy";

/**
 * The same numbers `PLAN_LANDING_INCLUDED` interpolated, so the catalogue can
 * carry `{posts}` instead of a baked-in `40`. Read from the SAME constants the
 * module reads — a second hand-typed 40 here would defeat the whole test.
 */
const PLAN_VARS: Record<SoldTier, Record<string, string | number>> = {
  lite: {
    posts: PLAN_LIMITS.lite.postsPerDay,
    refreshes: PLAN_LIMITS.lite.refreshesPerDay,
    // `{deals}` joined on 2026-09-02 with the owner's LITE 3 / PRO 5 caps.
    deals: PLAN_LIMITS.lite.campaigns,
  },
  pro: {
    posts: PLAN_LIMITS.pro.postsPerDay,
    refreshes: PLAN_LIMITS.pro.refreshesPerDay,
    credits: MONTHLY_CREDIT_ALLOTMENT.PRO,
    boosted: INCLUDED_BOOSTED_CAMPAIGNS.PRO,
    ceiling: BOOSTED_CAMPAIGN_CEILING.PRO,
    deals: PLAN_LIMITS.pro.campaigns,
  },
  max: {
    posts: PLAN_LIMITS.max.postsPerDay,
    refreshes: PLAN_LIMITS.max.refreshesPerDay,
    credits: MONTHLY_CREDIT_ALLOTMENT.MAX,
    boosted: INCLUDED_BOOSTED_CAMPAIGNS.MAX,
    boostedCredits: BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  },
};

// `{days}` joined `{posts}` on 2026-08-31, when `trial.limitSentence` started
// naming BOTH bounds. Read from the constants, never hand-typed — a second
// literal here would defeat the whole test.
const TRIAL_VARS = { posts: TRIAL_FREE_POSTS, days: TRIAL_TOTAL_DAYS };

/** Resolve a catalogue key's English value the way `translate()` would. */
function english(
  key: keyof typeof landingPricing,
  vars?: Record<string, string | number>,
): string {
  return interpolate(landingPricing[key], vars);
}

describe("landing pricing catalogue mirrors the shared pricing modules", () => {
  it.each(SOLD_TIERS)("%s tagline matches PLAN_CARD_TAGLINES", (plan) => {
    expect(english(`plan.tagline.${plan}`)).toBe(PLAN_CARD_TAGLINES[plan]);
  });

  it.each(SOLD_TIERS)(
    "%s feature bullets match PLAN_LANDING_INCLUDED, in order",
    (plan) => {
      const source = PLAN_LANDING_INCLUDED[plan];
      const fromCatalogue = source.map((_, i) =>
        english(
          `plan.included.${plan}.${i}` as keyof typeof landingPricing,
          PLAN_VARS[plan],
        ),
      );
      expect(fromCatalogue).toEqual([...source]);
    },
  );

  /**
   * A bullet ADDED to a tier would otherwise pass the test above — the map is
   * driven by the source array, so an un-mirrored extra key is invisible and
   * an un-mirrored extra BULLET renders as a humanised key on the landing
   * page. Counting both directions is what makes the mirror total.
   */
  it.each(SOLD_TIERS)(
    "%s has exactly as many catalogue bullets as source bullets",
    (plan) => {
      const keys = Object.keys(landingPricing).filter((k) =>
        k.startsWith(`plan.included.${plan}.`),
      );
      expect(keys).toHaveLength(PLAN_LANDING_INCLUDED[plan].length);
    },
  );

  /**
   * The inheritance line the Pro and Max cards open with (2026-09-03). One
   * key with a `{plan}` token, resolved against the SHORT plan name of the
   * tier below — the same sentence `tierInheritLine` builds for `/pricing`.
   */
  it.each(["pro", "max"] as const)(
    "%s's inheritance line matches tierInheritLine",
    (plan) => {
      const below = TIER_BELOW[plan]!;
      expect(english("plan.inherit", { plan: TIER_SHORT_NAME[below] })).toBe(
        tierInheritLine(plan),
      );
    },
  );

  it("Lite has no inheritance line — it inherits from nothing", () => {
    expect(TIER_BELOW.lite).toBeNull();
    expect(tierInheritLine("lite")).toBeNull();
  });

  it("Pro's absences match PLAN_LANDING_NOT_INCLUDED_PRO", () => {
    const fromCatalogue = PLAN_LANDING_NOT_INCLUDED_PRO.map((_, i) =>
      english(`plan.notIncludedPro.${i}` as keyof typeof landingPricing),
    );
    expect(fromCatalogue).toEqual([...PLAN_LANDING_NOT_INCLUDED_PRO]);
    expect(
      Object.keys(landingPricing).filter((k) =>
        k.startsWith("plan.notIncludedPro."),
      ),
    ).toHaveLength(PLAN_LANDING_NOT_INCLUDED_PRO.length);
  });

  it("Lite's absences match PLAN_LANDING_NOT_INCLUDED_LITE", () => {
    const fromCatalogue = PLAN_LANDING_NOT_INCLUDED_LITE.map((_, i) =>
      english(`plan.notIncludedLite.${i}` as keyof typeof landingPricing),
    );
    expect(fromCatalogue).toEqual([...PLAN_LANDING_NOT_INCLUDED_LITE]);
    expect(
      Object.keys(landingPricing).filter((k) =>
        k.startsWith("plan.notIncludedLite."),
      ),
    ).toHaveLength(PLAN_LANDING_NOT_INCLUDED_LITE.length);
  });

  it("the two-rails sentence matches PLAN_RAILS_SUMMARY", () => {
    expect(english("plan.railsSummary")).toBe(PLAN_RAILS_SUMMARY);
  });

  it("the trial sentences match app/trial-copy.ts", () => {
    expect(english("trial.limitSentence", TRIAL_VARS)).toBe(
      TRIAL_LIMIT_SENTENCE,
    );
    expect(english("trial.shortLabel", TRIAL_VARS)).toBe(TRIAL_SHORT_LABEL);
    expect(english("trial.includesSentence", TRIAL_VARS)).toBe(
      TRIAL_INCLUDES_SENTENCE,
    );
  });

  /**
   * The trial's SIZE may never be typed into the catalogue. `app/trial-copy.ts`
   * exists because five surfaces each hand-typed it and three disagreed;
   * baking the digit into four languages would rebuild that in four more
   * places, out of reach of every guard that watches the English side.
   */
  it("no trial string hardcodes either of the trial's numbers", () => {
    // ⚠️ RETARGETED 2026-08-31 (later) FROM `{posts}` TO `{days}`. The owner
    // narrowed the trial to the clock alone (*"it should be 7 days, theres no
    // 5 posts and the trial is over"*), so `trial.limitSentence` and
    // `trial.shortLabel` now interpolate the DAY count and
    // `trial.includesSentence` names no number at all.
    //
    // ⛔ NOT WEAKENED: the negative half now bans BOTH digits rather than one,
    // in every language, which is what the property was always for — five
    // surfaces once hand-typed the trial's size and three disagreed.
    for (const [key, value] of Object.entries(landingPricing)) {
      if (!key.startsWith("trial.")) continue;
      expect(value, key).not.toMatch(new RegExp(`\\b${TRIAL_FREE_POSTS}\\b`));
      expect(value, key).not.toMatch(new RegExp(`\\b${TRIAL_TOTAL_DAYS}\\b`));
    }
    // The two strings that DO state the bound must carry the token, or a
    // translator could quietly drop the number and leave a bound-less promise.
    expect(landingPricing["trial.limitSentence"]).toContain("{days}");
    expect(landingPricing["trial.shortLabel"]).toContain("{days}");
  });
});
