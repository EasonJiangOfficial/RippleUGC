/**
 * THE PLAN RECOMMENDER — one pure function, and NOT ONE NUMBER OF ITS OWN.
 *
 * Owner: *"I want questions asking about how many videos these creators want
 * edited for them and also posted and automatically warmed up for them. And
 * then based on all this information on the form, obviously choose, suggest,
 * recommend a plan for them. They saw how many credits they need, how many
 * campaigns they need, how many videos they need to get done, etc."*
 *
 * ═══ EVERY RATE AND EVERY LIMIT IS IMPORTED, NEVER TYPED ═══════════════════
 * A pricing recommender that restates a rate is a second price list, and the
 * one it disagrees with is the one the ledger charges. So:
 *
 *   EDIT, PREMIUM_POST, BOOSTED_CAMPAIGN   lib/credits/rates.ts, through
 *                                          `estimateCreditsFor` and
 *                                          `BOOSTED_CAMPAIGN_CREDITS_PER_MONTH`
 *   deal caps, posts/day                   lib/plan-features.ts `PLAN_LIMITS`
 *   boosted included / ceiling             lib/plan/boosted-campaigns.ts
 *   monthly included credits               lib/credits/plans.ts
 *   who may be handed off for editing      lib/plan/publish-routing.ts
 *   the top-up that closes a gap           lib/credits/packs.ts `recommendPack`
 *
 * `__tests__/flow-recommender-has-no-literals.guard.test.ts` asserts this file
 * carries no bare numeric literal past 0/1/2 and imports each module above.
 *
 * ═══ THE ASYMMETRY THE RATE TABLE'S OWN DOCBLOCK STATES ════════════════════
 * Normal API posting costs NO credits — it is bounded by
 * `PLAN_LIMITS[tier].postsPerDay` and nothing else. Only three things spend:
 *   • a BOOSTED (premium-rail) post, at PREMIUM_POST per PLATFORM,
 *   • an EDIT, at EDIT each,
 *   • a boosted DEAL past the tier's included count, at
 *     BOOSTED_CAMPAIGN_CREDITS_PER_MONTH a month.
 *
 * ═══ HOW A BOOSTED **DEAL** IS DERIVED FROM BOOSTED **VIDEOS** ═════════════
 * The form asks for boosted VIDEOS; the product bills boosted DEALS. Boosting
 * is a campaign-level setting, so the bridge is the boosted SHARE of their
 * month applied to their deals:
 *
 *     boostedDeals = ceil(deals * boosted / posted), capped at `deals`
 *
 * Someone who boosts a third of their videos is assumed to have a third of
 * their deals boosted, rounded UP so the quote is never short. The two honest
 * alternatives are both worse: "every deal is boosted" over-quotes everyone
 * who boosts a little, and "one deal is boosted" under-quotes an agency.
 * ⚠️ `clampNeeds` guarantees `deals >= 1` whenever `boosted > 0`, because a
 * boosted video with no deal to sit in is not an input the product has.
 *
 * ═══ THE PLAN IS SIZED FOR THE MONTH RIPPLE GETS THEM TO ═══════════════════
 * Owner, 2026-09-04, verbatim: *"For recommending plans the light plan should
 * never really be recommended. How this app works is that it scales UGC
 * creators. Let's say they're making 5 videos a day, Ripple will help them
 * make 10 videos, 20 videos a day, so it should never recommend the light
 * plan."*
 *
 * Two things follow, and they are the whole of this change:
 *   • LITE is never the pick. It stays a sold tier, stays on the cards and
 *     stays a column in `tiers` so the reader can see it lose. It is simply
 *     not a candidate. See {@link RECOMMENDABLE_TIERS}.
 *   • The posting volume is judged at the month RIPPLE GETS THEM TO, not the
 *     stated one — and that month is computed from their own four minute
 *     answers, never from a multiplier. See the note above
 *     {@link RECOMMENDABLE_TIERS} and `computePlanVideoDay`.
 */
import {
  BOOSTED_CAMPAIGN_CEILING,
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  INCLUDED_BOOSTED_CAMPAIGNS,
} from "@/lib/plan/boosted-campaigns";
import { PLAN_PUBLISH_ROUTING } from "@/lib/plan/publish-routing";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { monthlyCreditAllotment } from "@/lib/credits/plans";
import {
  MAX_VIDEOS_PER_MONTH,
  estimateCreditsFor,
  recommendPack,
  type CreditPack,
} from "@/lib/credits/packs";
import { BOOSTED_PLATFORMS } from "@/lib/pricing/credit-breakdown";
import {
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  MAX_UPLIFT_SHARE,
  computePlanVideoDay,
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
   THE FOUR NEW ANSWERS
   ══════════════════════════════════════════════════════════════════════════ */

export const NEED_KEYS = ["posted", "edited", "boosted", "deals"] as const;
export type NeedKey = (typeof NEED_KEYS)[number];

/** A month of intended work, as the visitor states it. */
export interface PlanNeeds {
  /** Videos they want POSTED for them in a month — every rail, the total. */
  posted: number;
  /** How many of those they want EDITED for them. A subset of `posted`. */
  edited: number;
  /** How many they want WARMED UP AND POSTED for them. A subset of `posted`. */
  boosted: number;
  /** UGC deals (campaigns) they run at once. */
  deals: number;
}

/**
 * Bounds. `posted` reaches `MAX_VIDEOS_PER_MONTH` — the same ceiling
 * /credits sizes against, so the two surfaces cannot quote different maxima.
 * ⛔ These are RANGE bounds for an input, never plan limits. The plan limits
 * are `PLAN_LIMITS` and they are consulted below, not here.
 */
export const NEED_LIMITS: Readonly<Record<NeedKey, { min: number; max: number }>> =
  Object.freeze({
    posted: { min: 0, max: MAX_VIDEOS_PER_MONTH },
    edited: { min: 0, max: MAX_VIDEOS_PER_MONTH },
    boosted: { min: 0, max: MAX_VIDEOS_PER_MONTH },
    // A deal count above the largest FINITE cap is expressible, because MAX is
    // uncapped and somebody has to be able to say so.
    deals: { min: 0, max: PLAN_LIMITS.pro.campaigns * DAYS_PER_MONTH },
  });

/**
 * Where every slider opens.
 *
 * ⚠️ `posted` IS THE EARNINGS FORM'S OWN DEFAULT, CARRIED FORWARD — the
 * videos-a-day answer times the month. A different figure here would make the
 * form contradict itself on the default path: the visitor says five a day on
 * screen one and then meets a slider claiming they want forty a month.
 *
 * `edited` and `boosted` open at ZERO on purpose. They are the two questions
 * where a pre-filled answer would put words in the visitor's mouth and then
 * quote them for it. `deals` opens at the smallest tier's cap: everybody who
 * is here runs at least one deal, and starting at zero would recommend from an
 * input nobody has.
 */
export const NEED_DEFAULTS: PlanNeeds = Object.freeze({
  posted: FLOW_DEFAULTS.videosPerDay * DAYS_PER_MONTH,
  edited: 0,
  boosted: 0,
  deals: PLAN_LIMITS.lite.campaigns,
});

function whole(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Arithmetic protection, and the two structural truths of the shape:
 * `edited` and `boosted` are both SUBSETS of `posted`, and a boosted video
 * needs a deal to live in.
 *
 * ⚠️ NOT schema validation — see {@link parseNeeds}, which is.
 */
export function clampNeeds(needs: PlanNeeds): PlanNeeds {
  const posted = whole(needs.posted, NEED_LIMITS.posted.min, NEED_LIMITS.posted.max);
  const edited = Math.min(posted, whole(needs.edited, NEED_LIMITS.edited.min, NEED_LIMITS.edited.max));
  const boosted = Math.min(posted, whole(needs.boosted, NEED_LIMITS.boosted.min, NEED_LIMITS.boosted.max));
  let deals = whole(needs.deals, NEED_LIMITS.deals.min, NEED_LIMITS.deals.max);
  if (boosted > 0 && deals < 1) deals = 1;
  return { posted, edited, boosted, deals };
}

/**
 * Shape check for a stored answer set, field by field. A missing or non-finite
 * field is CORRUPTION, not a default: it returns null and the form re-runs.
 * ⛔ Do not use `clampNeeds` for this — it would turn `{posted: "banana"}`
 * into a confident 0 instead of a fresh start.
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
    boosted: o.boosted as number,
    deals: o.deals as number,
  });
}

/* ══════════════════════════════════════════════════════════════════════════
   THE OWNER'S FRAMING: WHAT RIPPLE GETS THEM TO
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * ⬅️ `GROWTH_FLOOR`, `GROWTH_CEILING` AND `growthBand` ARE DELETED (2026-09-04).
 *
 * They multiplied the stated day by 2 and by 4 to size the plan, off the
 * owner's own illustration (*"making 5 videos a day, Ripple will help them
 * make 10 videos, 20 videos a day"*). Reading the result back, he rejected the
 * multiplier outright: *"is the 10-20 number the calculation or is the amount
 * you set as default? You shouldnt use default numbers, use calculations from
 * the quesitons"*, and then named the calculation he wanted: *"for the typeform
 * are you calculating how many more posts they could make with pro and max by
 * using their recording time, and then subtracting their editing time, warmup
 * time, inspo time since ripple covers it?"*
 *
 * Yes — that is {@link computePlanVideoDay} (lib/landing/earnings-flow.ts). It
 * keeps the time budget the visitor stated and re-prices one video with the
 * legs THIS plan automates removed, so two creators with the same output and
 * different edit times no longer get the same promise. `recommendPlan` takes
 * that day as its optional second argument and sizes `postsFit` against it.
 *
 * ⚠️ WHY OPTIONAL. `PlanNeeds` is the four PLAN questions and it is all a
 * caller has when the earnings half is not on hand. Without the day there is
 * no calculation to make, so the fit falls back to the day the visitor stated
 * (`postsPerDay`) and NOT to a multiple of it — a default wearing a
 * calculation's clothes is the thing that was just deleted.
 */

/**
 * The tiers the recommender may PICK. Owner, 2026-09-04: *"it should never
 * recommend the light plan"*.
 *
 * ⛔ NOT A FILTER ON THE TABLE. Every sold tier keeps its column in
 * `Recommendation.tiers`, ticks and crosses and all, and LITE keeps its card
 * on the pricing surface. What it loses is the badge, because the answer to
 * "which plan scales me" is never the tier with no editing and no boosting.
 */
/**
 * ⛳ WHAT ONE PLAN CAN ACTUALLY EDIT FOR THEM IN A MONTH.
 *
 * Owner, 2026-09-04, on a build where PRO and MAX both read 22 videos a day:
 * *"I swear pro and max are different, max has more features than pro that
 * reduce time more doesnt it?"*
 *
 * They are, and this is the difference. Editing is not a switch a plan turns
 * on, it is CREDITS: an edit costs `EDIT`, the boosted posts they asked for
 * spend from the same monthly allotment, and what is left is what Ripple can
 * edit. PRO's 90 and MAX's 190 therefore buy very different months, and
 * `computePlanVideoDay` turns that into different DAYS.
 *
 * ⛔ NOTHING HERE IS PRICED BY HAND. `estimateCreditsFor` is the same call the
 * quote and the charge share, asked for exactly one edit and exactly the
 * boosted posts they requested.
 *
 * ⚠️ THE SHARE IS A RATIO, NOT THEIR STATED COUNT. The whole point of the beat
 * is that the month grows; someone who wants half of it edited wants half of
 * the BIGGER month edited. Carrying the absolute forward would quietly shrink
 * the ask every time the model made them more productive.
 */
export function planEditingBudget(
  input: PlanNeeds,
  tier: SoldTier,
): PlanEditingBudget {
  const needs = clampNeeds(input);
  const perEdit = estimateCreditsFor({
    premiumPosts: 0,
    edits: 1,
    platforms: BOOSTED_PLATFORMS,
  }).totalCredits;
  const boostedCredits = estimateCreditsFor({
    premiumPosts: needs.boosted,
    edits: 0,
    platforms: BOOSTED_PLATFORMS,
  }).totalCredits;
  // `null` for a tier outside the credit system (LITE), which is exactly
  // "can edit nothing" here — and `PLAN_AUTOMATED_LEGS` already agrees.
  const included = monthlyCreditAllotment(tierKey(tier) as PrismaPlan) ?? 0;
  return {
    editedShare: needs.posted > 0 ? needs.edited / needs.posted : 0,
    maxEditedPerMonth:
      perEdit > 0
        ? Math.max(0, Math.floor((included - boostedCredits) / perEdit))
        : 0,
  };
}

export const RECOMMENDABLE_TIERS: readonly SoldTier[] = SOLD_TIERS.filter(
  (tier) => tier !== "lite",
);

/* ══════════════════════════════════════════════════════════════════════════
   THE RULE
   ══════════════════════════════════════════════════════════════════════════ */

/** How one tier measures up against one month of stated need. */
export interface TierFit {
  tier: SoldTier;
  /** `PLAN_LIMITS[tier].campaigns` — `Infinity` for MAX. */
  dealCap: number;
  dealsFit: boolean;
  /** `PLAN_LIMITS[tier].postsPerDay`. */
  postCap: number;
  postsFit: boolean;
  /** `BOOSTED_CAMPAIGN_CEILING` — 0 means the tier cannot boost at all. */
  boostedCeiling: number;
  boostedIncluded: number;
  boostedFit: boolean;
  /** May this tier hand a video to the editors at all? */
  editingFit: boolean;
  /**
   * Does the TIER include editing, regardless of what the visitor asked for?
   * `editingFit` is true for a Lite month that needs no edits — the month
   * fits — but a results table that then printed "Editing: Included" on
   * Lite was lying (owner, 2026-09-03: *"Editing is also not included in the
   * Lite plan. Editing is only included in the Pro and Max plans"*). This is
   * the plan fact; `editingFit` stays the fit.
   */
  editingIncluded: boolean;
  /** `MONTHLY_CREDIT_ALLOTMENT`, or 0 for a tier that is not credit-metered. */
  creditsIncluded: number;
  /** Credits this month costs ON THIS TIER (extra boosted deals differ). */
  creditsNeeded: number;
  /**
   * ⛳ THE SAME FIGURE, SPLIT — AND THE THREE PARTS SUM TO IT EXACTLY.
   *
   * The plan beat draws their month as a bar and the cards beat prints it as
   * one figure. Before these existed the bar re-derived its own segments from
   * `creditBreakdown` and never carried the extra-boosted-deal charge at all,
   * so a month with a 4th boosted deal drew a bar that was quietly shorter
   * than the number printed one beat later. One split, read by both.
   */
  creditsForEdits: number;
  creditsForBoosted: number;
  /** Boosted DEALS past this tier's included count, at the monthly rate. */
  creditsForDeals: number;
  /** What the tier includes, minus what the month spends. Never negative. */
  creditsLeft: number;
  creditsFit: boolean;
  /**
   * ⛳ VIDEOS A MONTH THIS TIER REALLY EDITS FOR THEM — beat one's own number,
   * carried onto the row that quotes the tier's credits.
   *
   * The cards beat printed "Credits a month 90 ✗" under a badge saying
   * RECOMMENDED, which reads as "the plan we picked does not cover you". The
   * true story is upstream and this is it: 90 credits edit 22 of the 75 they
   * asked for, and a pack covers the rest. ⛔ NOT recomputed on the card —
   * `computePlanVideoDay(...).editedPerMonth`, the figure the time bar's own
   * coverage is drawn from, so the two beats cannot disagree.
   */
  editedPerMonth: number;
  /** The pack that closes THIS tier's gap, or null when nothing is short. */
  topUp: CreditPack | null;
  /** Everything except the credit budget. */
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
  /**
   * Videos a day each tier's automation fits into the time budget the visitor
   * stated, BEFORE that tier's posting limit is applied — the figure
   * `postsFit` compares against the cap. Keyed by tier because the answer
   * genuinely differs: Lite leaves editing and ideation in the creator's
   * hands, Pro and Max take both.
   *
   * ⛔ NOT A MULTIPLE OF ANYTHING. It is `computePlanVideoDay(...).
   * uncappedVideosPerDay` when the earnings answers were supplied, and the
   * stated day itself when they were not. See the note above
   * {@link RECOMMENDABLE_TIERS}.
   */
  uncappedVideosPerDay: Readonly<Record<SoldTier, number>>;
  /**
   * The same days AFTER each tier's posting limit — the figure the visitor
   * would really get, and the one the uplift rule compares.
   */
  videosPerDay: Readonly<Record<SoldTier, number>>;
  /**
   * Videos a month each tier's spare credits could edit, once the boosted
   * posts they asked for are paid for. The gap between PRO's and MAX's is what
   * the plan beat states in one line.
   */
  maxEditedPerMonth: Readonly<Record<SoldTier, number>>;
  /** Deals that must be boosted. See the module header for the derivation. */
  boostedDeals: number;
  /**
   * Credits the BOOSTED half of their month costs, alone — the premium posts
   * and nothing else. The plan beat says "you asked for {n} boosted videos,
   * that is {these} credits", and separating it from `creditsNeeded` (which
   * also carries the edits and the extra boosted deals) is what lets that
   * sentence be true.
   */
  boostedCredits: number;
  /** Platforms assumed per boosted post, so the screen can label it. */
  platforms: number;
  /** One row per sold tier, in ascending order. The screen shows all three. */
  tiers: readonly TierFit[];
  /** The pick. */
  recommended: SoldTier;
  /** The top-up that closes the recommended tier's gap, or null if none. */
  topUp: CreditPack | null;
  /** Credits the recommended tier does not include. 0 when it covers them. */
  shortfall: number;
}

/**
 * THE SMALLEST TIER THAT FITS.
 *
 * A tier fits when ALL of these hold:
 *   1. the deal count is within `PLAN_LIMITS[tier].campaigns`
 *   2. the DERIVED posts a day (`uncappedVideosPerDay[tier]`) is within
 *      `PLAN_LIMITS[tier].postsPerDay`
 *   3. if they want any boosting, the tier may boost, and the derived boosted
 *      DEAL count is within `BOOSTED_CAMPAIGN_CEILING`
 *   4. if they want any editing, the tier may hand off to the editors
 *      (`PLAN_PUBLISH_ROUTING` — the same predicate the publisher routes on)
 *   5. the tier's included monthly credits cover the month
 *
 * If no tier clears 5, the pick is the smallest tier clearing 1-4 and the gap
 * is closed with `recommendPack`. If nothing clears 1-4 either — an input past
 * MAX's own caps — the pick is the largest tier, because "we cannot help you"
 * is never the right answer to somebody describing more work than anyone else.
 *
 * ⚠️ "SMALLEST" MEANS SMALLEST OF {@link RECOMMENDABLE_TIERS}, so the floor is
 * PRO. A month that would once have landed on LITE lands on PRO now.
 */
export function recommendPlan(
  input: PlanNeeds,
  day?: EarningsFlowInput,
): Recommendation {
  const needs = clampNeeds(input);
  const postsPerDay = Math.ceil(needs.posted / DAYS_PER_MONTH);
  /**
   * ⛳ THE DAY EACH TIER GETS THEM TO, out of the four minute answers. When the
   * earnings half is absent there is nothing to compute from and the stated
   * day stands in — never a multiple of it.
   */
  const days = SOLD_TIERS.map((tier) =>
    day ? computePlanVideoDay(day, tier, planEditingBudget(needs, tier)) : null,
  );
  const uncappedVideosPerDay = Object.fromEntries(
    SOLD_TIERS.map((tier, i) => [
      tier,
      days[i]?.uncappedVideosPerDay ?? postsPerDay,
    ]),
  ) as Record<SoldTier, number>;
  /**
   * The same days after each tier's own posting limit — what the visitor would
   * really get. This is what the uplift below compares, because MAX's bigger
   * cap is one of the two things it sells.
   */
  const videosPerDay = Object.fromEntries(
    SOLD_TIERS.map((tier, i) => [
      tier,
      days[i]?.videosPerDay ??
        Math.min(postsPerDay, PLAN_LIMITS[tier].postsPerDay),
    ]),
  ) as Record<SoldTier, number>;
  const maxEditedPerMonth = Object.fromEntries(
    SOLD_TIERS.map((tier) => [tier, planEditingBudget(needs, tier).maxEditedPerMonth]),
  ) as Record<SoldTier, number>;
  const boostedDeals =
    needs.posted > 0 && needs.boosted > 0
      ? Math.min(needs.deals, Math.ceil((needs.deals * needs.boosted) / needs.posted))
      : 0;
  const platforms = BOOSTED_PLATFORMS;
  const boostedCredits = estimateCreditsFor({
    premiumPosts: needs.boosted,
    edits: 0,
    platforms,
  }).totalCredits;

  const tiers: TierFit[] = SOLD_TIERS.map((tier, i) => {
    const key = tierKey(tier);
    const limits = PLAN_LIMITS[tier];
    const boostedCeiling = BOOSTED_CAMPAIGN_CEILING[key];
    const boostedIncluded = INCLUDED_BOOSTED_CAMPAIGNS[key];
    // `null` for a tier that is not credit-metered at all (LITE), which is
    // exactly "includes no credits" for this comparison.
    const creditsIncluded = monthlyCreditAllotment(key as PrismaPlan) ?? 0;
    const editingIncluded = PLAN_PUBLISH_ROUTING[key] === "EXTERNAL_HANDOFF";
    const editingFit = needs.edited === 0 || editingIncluded;

    // The metered actions, priced through the SAME table the ledger charges.
    const usage = estimateCreditsFor({
      premiumPosts: needs.boosted,
      edits: needs.edited,
      platforms,
    });
    const extraBoostedDeals = Math.max(0, boostedDeals - boostedIncluded);
    const creditsForDeals =
      extraBoostedDeals * BOOSTED_CAMPAIGN_CREDITS_PER_MONTH;
    const creditsNeeded = usage.totalCredits + creditsForDeals;

    const dealsFit = needs.deals <= limits.campaigns;
    // ⚠️ THE DERIVED DAY, NOT THE STATED ONE. This is what makes a big answer
    // land on MAX: when Pro's own automation would put them past 60 posts a
    // day, Pro does not fit and Max is the tier left standing.
    const postsFit = uncappedVideosPerDay[tier] <= limits.postsPerDay;
    const boostedFit = needs.boosted === 0 || boostedDeals <= boostedCeiling;
    const creditsFit = creditsNeeded <= creditsIncluded;
    const capsFit = dealsFit && postsFit && boostedFit && editingFit;
    const shortfall = Math.max(0, creditsNeeded - creditsIncluded);

    return {
      tier,
      dealCap: limits.campaigns,
      dealsFit,
      postCap: limits.postsPerDay,
      postsFit,
      boostedCeiling,
      boostedIncluded,
      boostedFit,
      editingFit,
      editingIncluded,
      creditsIncluded,
      creditsNeeded,
      creditsForEdits: usage.editCredits,
      creditsForBoosted: usage.postCredits,
      creditsForDeals,
      creditsLeft: Math.max(0, creditsIncluded - creditsNeeded),
      creditsFit,
      // `days[i]` is null when the earnings half was not supplied — there is
      // no month to measure the editing against, so the honest answer is 0.
      editedPerMonth: days[i]?.editedPerMonth ?? 0,
      topUp: shortfall > 0 ? recommendPack(shortfall) : null,
      capsFit,
      fits: capsFit && creditsFit,
      shortfall,
    };
  });

  const candidates = tiers.filter((t) => RECOMMENDABLE_TIERS.includes(t.tier));
  const last = candidates[candidates.length - 1];
  const smallest =
    candidates.find((t) => t.fits) ??
    candidates.find((t) => t.capsFit) ??
    last;
  /**
   * ⛳ AND THEN THE UPLIFT. The rules above are about what a month FITS INTO;
   * this one is about what it GETS YOU, which is the question the chapter is
   * actually asking (owner: *"how many more videos they could be pumping
   * out"*). When the biggest tier's own credits buy enough extra editing to
   * put its day meaningfully ahead — {@link MAX_UPLIFT_SHARE} — that is the
   * plan, even though the smaller one "fits".
   *
   * ⚠️ IT CANNOT FIRE ON A MADE-UP NUMBER. Both sides are
   * `computePlanVideoDay`, so with no earnings answers in hand every tier's
   * day is the SAME stated day and the comparison is never true.
   *
   * ⛔ AND IT CANNOT FIRE ON ZERO. `0 >= 0 * 1.1` is TRUE, so an answer set
   * that models to no videos at all on ANY tier — filming at zero minutes,
   * only reachable by hand-editing the stored answers, since the question
   * clamps to a one-minute floor — used to hand the visitor the most
   * expensive plan on the strength of two zeroes. A ratio needs a real
   * denominator; below it there is no uplift to be ahead by.
   */
  const pick =
    smallest !== last &&
    last.capsFit &&
    videosPerDay[smallest.tier] > 0 &&
    videosPerDay[last.tier] >= videosPerDay[smallest.tier] * (1 + MAX_UPLIFT_SHARE)
      ? last
      : smallest;

  return {
    needs,
    postsPerDay,
    uncappedVideosPerDay,
    videosPerDay,
    maxEditedPerMonth,
    boostedDeals,
    boostedCredits,
    platforms,
    tiers,
    recommended: pick.tier,
    // The pick's own row already carries it — see `TierFit.topUp`.
    topUp: pick.topUp,
    shortfall: pick.shortfall,
  };
}
