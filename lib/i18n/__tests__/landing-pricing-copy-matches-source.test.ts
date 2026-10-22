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
  PLAN_CARD_LINES,
  PLAN_RAILS_SUMMARY,
  SOLD_TIERS,
  type SoldTier,
} from "@/lib/pricing-display";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { INCLUDED_BOOSTED_CAMPAIGNS } from "@/lib/plan/boosted-campaigns";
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
    deals: PLAN_LIMITS.lite.campaigns,
  },
  pro: {
    posts: PLAN_LIMITS.pro.postsPerDay,
    credits: MONTHLY_CREDIT_ALLOTMENT.PRO,
    boosted: INCLUDED_BOOSTED_CAMPAIGNS.PRO,
    deals: PLAN_LIMITS.pro.campaigns,
  },
  max: {
    posts: PLAN_LIMITS.max.postsPerDay,
    credits: MONTHLY_CREDIT_ALLOTMENT.MAX,
    boosted: INCLUDED_BOOSTED_CAMPAIGNS.MAX,
    // MAX has a finite deal cap again (10) since 2026-10-21, so its card names it.
    deals: PLAN_LIMITS.max.campaigns,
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
  // ⛳ 2026-09-04. The cards render PLAN_CARD_LINES now — owner: *"there's
  // just so much reiteration of everything. There are so many fucking words.
  // It's so wordy. No one wants to read all this."* The tagline, the
  // "Everything in {plan}, plus:" line, the long PLAN_LANDING_INCLUDED
  // bullets and the notIncludedLite/Pro lists left the catalogue with their
  // elements, so the mirror tests for them left with them. What is pinned is
  // the same property for the new lists: byte-identical to the source, in
  // order, with exactly as many keys as source lines.
  it.each(SOLD_TIERS)(
    "%s 'What you get' lines match PLAN_CARD_LINES[tier].get, in order",
    (plan) => {
      const source = PLAN_CARD_LINES[plan].get;
      const fromCatalogue = source.map((_, i) =>
        english(
          `plan.line.${plan}.${i}` as keyof typeof landingPricing,
          PLAN_VARS[plan],
        ),
      );
      expect(fromCatalogue).toEqual([...source]);
      expect(
        Object.keys(landingPricing).filter((k) =>
          k.startsWith(`plan.line.${plan}.`),
        ),
      ).toHaveLength(source.length);
    },
  );

  it.each(SOLD_TIERS)(
    "%s 'Not included' lines match PLAN_CARD_LINES[tier].not, in order",
    (plan) => {
      const source = PLAN_CARD_LINES[plan].not;
      const fromCatalogue = source.map((_, i) =>
        english(`plan.not.${plan}.${i}` as keyof typeof landingPricing),
      );
      expect(fromCatalogue).toEqual([...source]);
      expect(
        Object.keys(landingPricing).filter((k) =>
          k.startsWith(`plan.not.${plan}.`),
        ),
      ).toHaveLength(source.length);
    },
  );

  it("no plan.line string hand-types a cap, a credit count or a boosted count", () => {
    // Every number is a token. A digit in the English template is a number a
    // translator would copy and the ledger would not. "4x planner runway" is
    // copy (lib/plan/max-benefits.ts writes "Four times" out too).
    for (const [key, value] of Object.entries(landingPricing)) {
      if (!key.startsWith("plan.line.")) continue;
      expect(value.replace(/4x/, ""), key).not.toMatch(/\d/);
    }
  });

  it("the deleted card copy is gone from the catalogue, not parked", () => {
    for (const key of Object.keys(landingPricing)) {
      expect(key).not.toMatch(/^plan\.(tagline|inherit|included|notIncluded)/);
    }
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
