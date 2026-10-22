/**
 * THE PLAN RECOMMENDER — one pure function, and NOT ONE NUMBER OF ITS OWN.
 *
 * Owner: *"based on all this information on the form, obviously choose,
 * suggest, recommend a plan for them."*
 *
 * ═══ BOOSTED POSTING HAS ENDED (owner, 2026-10-21) ═════════════════════════
 * *"turn off boosted posting across the board for everyone"* and *"revert the
 * prices to the previous versions"* with *"Old plans exactly"*. So the
 * recommendation is Pro or Max, decided by the visitor's UGC deals and the
 * posts a day their own answers imply. Credits are for EDITING only. There is
 * no boosted question, no boosted deal, no boosted credit and no Lite pick.
 *
 * ═══ EVERY RATE AND EVERY LIMIT IS IMPORTED, NEVER TYPED ═══════════════════
 *   EDIT                                  lib/credits/packs.ts `estimateCreditsFor`
 *   deal caps, posts/day                  lib/plan-features.ts `PLAN_LIMITS`
 *   monthly included credits              lib/credits/plans.ts
 *   which tiers include editing           lib/editor/lite-editing-lock.ts `EDITING_UNLOCKED_PLANS`
 *   the top-up that closes a gap          lib/credits/packs.ts `recommendPack`
 *   the tiers on sale                     lib/pricing-display.ts `SOLD_TIERS`
 *
 * `__tests__/flow-recommender-has-no-literals.guard.test.ts` asserts this file
 * carries no bare numeric literal past 0/1/2.
 */
import { EDITING_UNLOCKED_PLANS } from "@/lib/editor/lite-editing-lock";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { monthlyCreditAllotment } from "@/lib/credits/plans";
import {
  MAX_VIDEOS_PER_MONTH,
  estimateCreditsFor,
  recommendPack,
  type CreditPack,
} from "@/lib/credits/packs";
import {
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  MAX_UPLIFT_SHARE,
  computePlanVideoDay,
  potentialDealsForPlan,
  type EarningsFlowInput,
  type PlanEditingBudget,
} from "@/lib/landing/earnings-flow";
import { SOLD_TIERS, type SoldTier } from "@/lib/pricing-display";
import type { PlanTier } from "@/lib/plan-tiers";
import type { Plan as PrismaPlan } from "@prisma/client";

/** `"pro"` on a card, `"PRO"` in every limits table. One conversion, here. */
function tierKey(tier: SoldTier): PlanTier {
  return tier.toUpperCase() as PlanTier;
}

/* ══════════════════════════════════════════════════════════════════════════
   THE ANSWERS
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * ⚠️ `posted` IS DERIVED, NOT ASKED (see {@link derivePosted}), but it stays in
 * the shape so a stored answer set parses. An answer set stored while boosted
 * posting existed also carries a `boosted` field; {@link parseNeeds} ignores it,
 * so those visitors keep their answers instead of re-running the form.
 */
export const NEED_KEYS = ["posted", "edited", "deals"] as const;
export type NeedKey = (typeof NEED_KEYS)[number];

/** A month of intended work, as the visitor states it. */
export interface PlanNeeds {
  /** Videos they want POSTED in a month. Derived from the volume answer. */
  posted: number;
  /** How many of those they want EDITED for them. A subset of `posted`. */
  edited: number;
  /** UGC deals (campaigns) they run at once. */
  deals: number;
}

/**
 * Bounds. ⛔ RANGE bounds for an input, never plan limits. A deal count above
 * the largest cap is expressible, because somebody has to be able to say so.
 */
export const NEED_LIMITS: Readonly<Record<NeedKey, { min: number; max: number }>> =
  Object.freeze({
    posted: { min: 0, max: MAX_VIDEOS_PER_MONTH },
    edited: { min: 0, max: MAX_VIDEOS_PER_MONTH },
    deals: { min: 0, max: PLAN_LIMITS.pro.campaigns * DAYS_PER_MONTH },
  });

/**
 * Where every control opens. `edited` opens at ZERO so a pre-filled answer
 * never puts words in the visitor's mouth; `deals` opens at ONE, because
 * everybody here runs at least one deal. ⚠️ Not at Pro's cap: a default equal
 * to the cap leaves no room for more deals, and the "with Ripple" figure on
 * the default run would then equal today's.
 */
export const NEED_DEFAULTS: PlanNeeds = Object.freeze({
  posted: FLOW_DEFAULTS.videosPerDay * DAYS_PER_MONTH,
  edited: 0,
  deals: NEED_LIMITS.deals.min + 1,
});

function whole(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Arithmetic protection: `edited` is a SUBSET of `posted`. */
export function clampNeeds(needs: PlanNeeds): PlanNeeds {
  const posted = whole(needs.posted, NEED_LIMITS.posted.min, NEED_LIMITS.posted.max);
  const edited = Math.min(
    posted,
    whole(needs.edited, NEED_LIMITS.edited.min, NEED_LIMITS.edited.max),
  );
  const deals = whole(needs.deals, NEED_LIMITS.deals.min, NEED_LIMITS.deals.max);
  return { posted, edited, deals };
}

/** One volume, theirs: videos a day times the month. Never a default. */
export function derivePosted(day: EarningsFlowInput): number {
  const perDay = Math.max(0, Math.round(day.videosPerDay));
  return Math.min(NEED_LIMITS.posted.max, perDay * DAYS_PER_MONTH);
}

/**
 * Shape check for a stored answer set, field by field. A missing or non-finite
 * field is CORRUPTION, not a default: it returns null and the form re-runs.
 */
export function parseNeeds(raw: unknown): PlanNeeds | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  for (const key of NEED_KEYS) {
    if (typeof o[key] !== "number" || !Number.isFinite(o[key] as number)) {
      return null;
    }
  }
  return clampNeeds({
    posted: o.posted as number,
    edited: o.edited as number,
    deals: o.deals as number,
  });
}

/**
 * The tiers the recommender may PICK, and the tiers every comparison draws:
 * the tiers on sale, Pro and Max. ⛔ Never Lite. Lite is off sale (owner,
 * 2026-10-21: *"Old plans exactly"*); a Lite subscriber keeps their plan on
 * /billing, but no surface recommends or sells it.
 *
 * `(tier as string)` because once `SOLD_TIERS` is Pro and Max alone the
 * comparison has no overlap and TypeScript refuses it; the filter is then a
 * no-op and stays as the guarantee.
 */
export const RECOMMENDABLE_TIERS: readonly SoldTier[] = SOLD_TIERS.filter(
  (tier) => (tier as string) !== "lite",
);

/**
 * What one plan can edit for them in a month: the share they asked for, and
 * whether the tier's included credits pay for editing at all.
 */
export function planEditingBudget(
  input: PlanNeeds,
  tier: SoldTier,
): PlanEditingBudget {
  const needs = clampNeeds(input);
  const included = monthlyCreditAllotment(tierKey(tier) as PrismaPlan) ?? 0;
  return {
    editedShare: needs.posted > 0 ? needs.edited / needs.posted : 0,
    maxEditedPerMonth: included > 0 ? Number.MAX_SAFE_INTEGER : 0,
  };
}

/* ══════════════════════════════════════════════════════════════════════════
   THE RULE
   ══════════════════════════════════════════════════════════════════════════ */

/** How one tier measures up against one month of stated need. */
export interface TierFit {
  tier: SoldTier;
  /** `PLAN_LIMITS[tier].campaigns`. */
  dealCap: number;
  dealsFit: boolean;
  /** `PLAN_LIMITS[tier].postsPerDay`. */
  postCap: number;
  postsFit: boolean;
  /** May this month's editing ask be handed to the editors on this tier? */
  editingFit: boolean;
  /** Does the TIER include editing, whatever the visitor asked for? */
  editingIncluded: boolean;
  /** `MONTHLY_CREDIT_ALLOTMENT`, or 0 for a tier that is not credit-metered. */
  creditsIncluded: number;
  /** Credits this month's EDITS cost. Credits pay for nothing else. */
  creditsNeeded: number;
  /** What the tier includes, minus what the month spends. Never negative. */
  creditsLeft: number;
  creditsFit: boolean;
  /** Videos a month this tier really edits for them (beat one's figure). */
  editedPerMonth: number;
  /** The pack that closes THIS tier's gap, or null when nothing is short. */
  topUp: CreditPack | null;
  /** Deals and posts a day. */
  capsFit: boolean;
  /** Everything, credits included. */
  fits: boolean;
  /** Credits past what the tier includes. 0 when it covers them. */
  shortfall: number;
}

export interface Recommendation {
  /** The answers after clamping, so the screen echoes what was actually used. */
  needs: PlanNeeds;
  /** Posts a day today, rounded up. What the visitor told us. */
  postsPerDay: number;
  /** Videos a day each tier's automation fits, BEFORE its posting limit. */
  uncappedVideosPerDay: Readonly<Record<SoldTier, number>>;
  /** The same days AFTER each tier's posting limit. */
  videosPerDay: Readonly<Record<SoldTier, number>>;
  /** Videos a month each tier's credits could edit. */
  maxEditedPerMonth: Readonly<Record<SoldTier, number>>;
  /** Videos a day one of their deals takes, out of their own two answers. */
  perDealRate: number;
  /** How many deals of that size each tier could carry, within its cap. */
  dealsPossible: Readonly<Record<SoldTier, number>>;
  /**
   * WHY THE PICK IS MAX, when it is. `null` on a PRO pick, and ⛔ NEVER null
   * on a MAX pick: deals (Pro's deal cap), posts (Pro's posting cap), credits
   * (Pro's included credits do not cover the editing), or ideas (Pro fits,
   * and the uplift fired). Both tiers edit without limit in the day model
   * (`planEditingBudget`), so the uplift's only cause is Max finding more of
   * their ideas (`IDEATION_COVERED_SHARE`), never editing (review UI-1).
   */
  maxReason: "deals" | "posts" | "credits" | "ideas" | null;
  /** One row per tier on sale, in ascending order. */
  tiers: readonly TierFit[];
  /** The pick. Pro or Max, never Lite. */
  recommended: SoldTier;
  /** The top-up that closes the recommended tier's gap, or null if none. */
  topUp: CreditPack | null;
  /** Credits the recommended tier does not include. 0 when it covers them. */
  shortfall: number;
}

function byTier<T>(make: (tier: SoldTier, i: number) => T): Record<SoldTier, T> {
  return Object.fromEntries(
    RECOMMENDABLE_TIERS.map((tier, i) => [tier, make(tier, i)]),
  ) as Record<SoldTier, T>;
}

/**
 * THE SMALLEST TIER THAT FITS.
 *
 * A tier fits when ALL of these hold:
 *   1. the deal count is within `PLAN_LIMITS[tier].campaigns`
 *   2. the DERIVED posts a day is within `PLAN_LIMITS[tier].postsPerDay`
 *   3. if they want editing, the tier may hand off to the editors
 *   4. the tier's included monthly credits cover the editing
 *
 * If no tier clears 4, the pick is the smallest clearing 1-3 and the gap is
 * closed with `recommendPack`. If nothing clears 1-3 either, the pick is the
 * largest tier. Then the uplift: when Max's day is ahead by at least
 * {@link MAX_UPLIFT_SHARE}, Max is the pick.
 */
export function recommendPlan(
  input: PlanNeeds,
  day?: EarningsFlowInput,
): Recommendation {
  const needs = clampNeeds(
    day ? { ...input, posted: derivePosted(day) } : input,
  );
  const postsPerDay = Math.ceil(needs.posted / DAYS_PER_MONTH);
  const days = RECOMMENDABLE_TIERS.map((tier) =>
    day ? computePlanVideoDay(day, tier, planEditingBudget(needs, tier)) : null,
  );
  const uncappedVideosPerDay = byTier(
    (_, i) => days[i]?.uncappedVideosPerDay ?? postsPerDay,
  );
  const videosPerDay = byTier(
    (tier, i) =>
      days[i]?.videosPerDay ??
      Math.min(postsPerDay, PLAN_LIMITS[tier].postsPerDay),
  );
  const maxEditedPerMonth = byTier(
    (tier) => planEditingBudget(needs, tier).maxEditedPerMonth,
  );
  const perDealRate =
    day && needs.deals > 0 ? day.videosPerDay / needs.deals : 0;
  const dealsPossible = byTier((tier) =>
    needs.deals > 0 ? potentialDealsForPlan(tier, needs.deals) : 0,
  );
  // Editing is the one metered action, priced through the ledger's table.
  const creditsNeeded = estimateCreditsFor({
    premiumPosts: 0,
    edits: needs.edited,
  }).editCredits;

  const tiers: TierFit[] = RECOMMENDABLE_TIERS.map((tier, i) => {
    const key = tierKey(tier);
    const limits = PLAN_LIMITS[tier];
    const creditsIncluded = monthlyCreditAllotment(key as PrismaPlan) ?? 0;
    // The editing rule itself (owner 2026-10-21: "only availbe on max and pro"),
    // never the retired boosted routing table (review n2).
    const editingIncluded = EDITING_UNLOCKED_PLANS.includes(key as PrismaPlan);
    const editingFit = needs.edited === 0 || editingIncluded;
    const dealsFit = needs.deals <= limits.campaigns;
    const postsFit = uncappedVideosPerDay[tier] <= limits.postsPerDay;
    const creditsFit = creditsNeeded <= creditsIncluded;
    const capsFit = dealsFit && postsFit && editingFit;
    const shortfall = Math.max(0, creditsNeeded - creditsIncluded);
    return {
      tier,
      dealCap: limits.campaigns,
      dealsFit,
      postCap: limits.postsPerDay,
      postsFit,
      editingFit,
      editingIncluded,
      creditsIncluded,
      creditsNeeded,
      creditsLeft: Math.max(0, creditsIncluded - creditsNeeded),
      creditsFit,
      editedPerMonth: days[i]?.editedPerMonth ?? 0,
      topUp: shortfall > 0 ? recommendPack(shortfall) : null,
      capsFit,
      fits: capsFit && creditsFit,
      shortfall,
    };
  });

  const last = tiers[tiers.length - 1];
  const smallest =
    tiers.find((t) => t.fits) ?? tiers.find((t) => t.capsFit) ?? last;
  // ⛔ The uplift cannot fire on zero: `0 >= 0 * 1.1` is true.
  const pick =
    smallest !== last &&
    last.capsFit &&
    videosPerDay[smallest.tier] > 0 &&
    videosPerDay[last.tier] >= videosPerDay[smallest.tier] * (1 + MAX_UPLIFT_SHARE)
      ? last
      : smallest;

  const proRow = tiers.find((t) => t.tier === "pro");
  const maxReason: Recommendation["maxReason"] =
    pick.tier !== "max" || !proRow
      ? null
      : !proRow.dealsFit
        ? "deals"
        : !proRow.postsFit
          ? "posts"
          : !proRow.creditsFit
            ? "credits"
            : "ideas";

  return {
    needs,
    postsPerDay,
    uncappedVideosPerDay,
    videosPerDay,
    maxEditedPerMonth,
    perDealRate,
    dealsPossible,
    maxReason,
    tiers,
    recommended: pick.tier,
    topUp: pick.topUp,
    shortfall: pick.shortfall,
  };
}
