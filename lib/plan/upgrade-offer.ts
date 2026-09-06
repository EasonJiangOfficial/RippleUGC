/**
 * lib/plan/upgrade-offer.ts — WHICH TIER AN UPGRADE PROMPT IS ALLOWED TO NAME,
 * AND WHAT IT IS ALLOWED TO CLAIM.
 *
 * ═══ THE BUG THIS CLOSES ═══════════════════════════════════════════════════
 * Owner, 2026-09-06, verbatim: *"also make sure theres things telling people to
 * upgrade from lite to pro or pro to max depending on what new plan theyre
 * on"*.
 *
 * Every upgrade sell in the tree was PLAN-BLIND. `PLAN_UPGRADE_ACTION`
 * (./refusal-action.ts) is one frozen object — one href, one label, "Choose a
 * plan" — and roughly a dozen surfaces hard-type the SENTENCE beside it
 * ("Upgrade to Pro or Max", "Upgrade to Pro"). Neither the object nor the
 * sentences know who is reading. The concrete embarrassments that produces:
 *
 *   · a PRO creator out of their 3 daily refreshes is told *"Upgrade to Pro to
 *     refresh metrics"* (app/dashboard/page.tsx:784) — sold the tier they are
 *     already paying for;
 *   · a PRO creator past their bundled boosted allowance is told *"Upgrade to
 *     Pro or Max"*, half of which is a no-op;
 *   · a MAX creator has nothing left to buy and must never be shown an upgrade
 *     prompt at all.
 *
 * ═══ WHAT THIS MODULE IS ═══════════════════════════════════════════════════
 * The ONE place that answers "given the plan this creator is on, which tier
 * does an upgrade prompt name, and which true sentences may it use". A surface
 * renders the result; it never re-derives the decision. That is the same shape
 * — and the same reason — as `planRefusalAction` in ./refusal-action.ts: the
 * DECISION must not be re-implemented per surface, because that is precisely
 * how a dozen surfaces drifted into naming the wrong tier.
 *
 * ⚠️ PRESENTATION, NEVER ENTITLEMENT. Returning `null` grants nothing and
 * returning an offer refuses nothing. Every gate re-decides server-side.
 *
 * ═══ THE COPY IS DERIVED, NEVER TYPED ══════════════════════════════════════
 * Every reason below is read out of the module that already owns the fact:
 * `PLAN_LIMITS` and `PLAN_FEATURES` (lib/plan-features.ts),
 * `MONTHLY_CREDIT_ALLOTMENT` (lib/credits/plans.ts), and the vetted
 * `MAX_ONLY_BENEFITS` registry (./max-benefits.ts). Nothing here is a
 * marketing sentence somebody invented — if a number moves, the prompt moves
 * with it, and a benefit cannot be advertised that no module enforces.
 *
 * ═══ THE TWO OWNER RULINGS THAT BIND THE COPY ══════════════════════════════
 * 1. ⛔ **A PRO→MAX PROMPT SELLS VOLUME, NEVER FEATURES.** Owner: PRO and MAX
 *    have the same feature access — *"insp section, auto editing, auto posting,
 *    all the features"*. So {@link MAX_UPGRADE_REASONS} is built exclusively
 *    from headroom: credits a month, API posts a day, view refreshes a day, UGC
 *    deals, planner runway.
 *
 *    ⚠️ RECORDED DISCREPANCY, NOT SILENTLY RESOLVED. The shipped tree does
 *    hold exactly ONE genuine MAX-only FEATURE: the Inspiration research agent
 *    ("AI Ask"), `pro: false / max: true` in `PLAN_FEATURES` and entry
 *    `research-agent` in `MAX_ONLY_BENEFITS`, pulled back from PRO by a dated
 *    owner ruling on 2026-08-31. It is DELIBERATELY EXCLUDED here: the
 *    2026-09-06 ruling above is later and explicit, and under-selling MAX is
 *    survivable where mis-selling it is not. If the owner wants it sold, add it
 *    to {@link MAX_UPGRADE_REASONS} — do not "fix" the derivation to sweep in
 *    every `pro: false` row, which would also sweep in whatever lands next.
 *
 * 2. ⛔ **LITE IS NOT A METERED PLAN WITH A ZERO BALANCE.** LITE is outside the
 *    credit system entirely (lib/credits/plans.ts header). So the LITE→PRO
 *    credit line states what PRO *gains* and says LITE does not use credits at
 *    all; it never prints a LITE allotment, because there is not one.
 *
 * VOCABULARY: "boosted UGC deal" / "boosted posting" only. Never "premium"
 * anything — the strings below come from `PLAN_FEATURES`, which already obeys
 * this, which is another reason not to retype them.
 */
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { PLAN_FEATURES, PLAN_LIMITS } from "@/lib/plan-features";
import type { PlanTier } from "@/lib/plan-tiers";
import {
  PLANNER_RUNWAY_ROWS_BASE,
  PLANNER_RUNWAY_ROWS_MAX,
} from "@/lib/plan/max-benefits";
import { PLAN_UPGRADE_ACTION, type PlanRefusalAction } from "./refusal-action";

/** The only two tiers an upgrade prompt may ever name. */
export type UpgradeTier = "PRO" | "MAX";

/**
 * ⛔ THE MATRIX, AND THE WHOLE POINT OF THE FILE.
 *
 * Exhaustive over `PlanTier` on purpose: a `Record<PlanTier, …>` makes a new
 * tier a COMPILE ERROR here rather than a tier that silently inherits the wrong
 * sell.
 *
 * MAX and ADMIN map to `null` — **a MAX creator sees no upgrade prompt at
 * all**, which is the specific embarrassment this exists to prevent. ADMIN is
 * not a billing tier (lib/plan-tiers.ts) and has nothing to buy either.
 *
 * FREE joins LITE at PRO. FREE is no longer sold and a FREE row is a legacy
 * artefact, but if one ever reaches a prompt, PRO is the correct next step —
 * it is the tier the rest of the entry-tier copy already sells.
 */
export const UPGRADE_TIER_BY_PLAN: Readonly<
  Record<PlanTier, UpgradeTier | null>
> = Object.freeze({
  FREE: "PRO",
  LITE: "PRO",
  PRO: "MAX",
  MAX: null,
  ADMIN: null,
});

/** Short product names, as every existing refusal sentence already writes them. */
const TIER_LABEL: Readonly<Record<UpgradeTier, string>> = Object.freeze({
  PRO: "Pro",
  MAX: "Max",
});

/**
 * Which tiers a gated page is on, phrased for a creator. Selling PRO means the
 * page is on BOTH paid tiers above them; selling MAX means it is on MAX alone.
 * Exhaustive over `UpgradeTier`, so a new tier is a compile error rather than a
 * sentence that quietly omits it.
 */
const AVAILABLE_ON_LABEL: Readonly<Record<UpgradeTier, string>> = Object.freeze({
  PRO: "Pro and Max",
  MAX: "Max",
});

/** `Infinity` reads as a number in a template; "Unlimited" is what we sell. */
function count(n: number): string {
  return Number.isFinite(n) ? String(n) : "Unlimited";
}

/**
 * The FEATURES — capabilities, not headroom — that LITE genuinely does not
 * have and PRO does, read straight off the marketed matrix.
 *
 * ⚠️ THE PREDICATE IS `pro !== false`, NOT `max !== false`. That is what keeps
 * the Inspiration research agent (`lite: false, pro: false, max: true`) out of
 * a LITE→PRO sell: buying PRO does not get it, so promising it would be a
 * mis-sell of exactly the kind `PlanUpgradePrompt`'s `onboardingReason` was
 * added to prevent.
 *
 * ⛔ THE HYPER CREDITS ROW IS EXCLUDED, FOR TWO INDEPENDENT REASONS, EITHER OF
 * WHICH ALONE WOULD BE ENOUGH. It qualifies for the filter — `creditsCell("LITE")`
 * evaluates to `false`, because LITE is outside the credit system — but:
 *
 *   1. AN ALLOTMENT IS NOT A CAPABILITY. It is stated below in its own line,
 *      in the LITE-safe wording owner ruling 2 requires. Left in the filter it
 *      would also be printed twice.
 *   2. ⚠️ ITS MARKETED NAME BREAKS THE VOCABULARY RULE. As of this SHA the row
 *      is literally *"credits for premium posting & editing (0.5 per platform
 *      posted)"* (lib/plan-features.ts), and the owner's standing ruling is
 *      "boosted UGC deal" / "boosted posting" only, never "premium" anything.
 *      That string is rendered by the pricing table and by every surface that
 *      maps `PLAN_FEATURES`, so RENAMING IT IS A SEPARATE, WIDER CHANGE than
 *      this one and is NOT made here — it is reported instead. This exclusion
 *      keeps the defect out of the upgrade prompts without pretending to have
 *      fixed it everywhere.
 *
 * The match is on the word "credits" rather than the full sentence on purpose:
 * the sentence is marketing copy that moves, and a filter pinned to it would
 * silently stop excluding the row the next time somebody edits it.
 */
export const LITE_TO_PRO_FEATURE_GAINS: readonly string[] = Object.freeze(
  PLAN_FEATURES.filter(
    (f) => f.lite === false && f.pro !== false && !/credits/i.test(f.feature),
  ).map((f) => f.feature),
);

/**
 * LITE → PRO. Capabilities first, because they are what LITE actually cannot
 * do; the numbers follow.
 */
export const PRO_UPGRADE_REASONS: readonly string[] = Object.freeze([
  ...LITE_TO_PRO_FEATURE_GAINS,
  `${PLAN_LIMITS.pro.postsPerDay} API posts a day, up from ${PLAN_LIMITS.lite.postsPerDay}`,
  `${count(PLAN_LIMITS.pro.campaigns)} UGC Deals, up from ${count(PLAN_LIMITS.lite.campaigns)}`,
  `${PLAN_LIMITS.pro.refreshesPerDay} view refreshes a day, up from ${PLAN_LIMITS.lite.refreshesPerDay}`,
  // ⛔ Owner ruling 2: never render LITE as "0 credits". LITE is outside the
  // credit system, so this line states what PRO gains and says so plainly.
  `${MONTHLY_CREDIT_ALLOTMENT.PRO} credits a month for editing and boosted posting — Lite does not use credits at all`,
]);

/**
 * PRO → MAX. **Volume only** — see ruling 1 in the module header. Every line is
 * a headroom delta between two numbers this repo already enforces.
 */
export const MAX_UPGRADE_REASONS: readonly string[] = Object.freeze([
  `${MONTHLY_CREDIT_ALLOTMENT.MAX} credits a month, up from ${MONTHLY_CREDIT_ALLOTMENT.PRO}`,
  `${PLAN_LIMITS.max.postsPerDay} API posts a day, up from ${PLAN_LIMITS.pro.postsPerDay}`,
  `${count(PLAN_LIMITS.max.campaigns)} UGC Deals, up from ${count(PLAN_LIMITS.pro.campaigns)}`,
  `${PLAN_LIMITS.max.refreshesPerDay} view refreshes a day, up from ${PLAN_LIMITS.pro.refreshesPerDay}`,
  `${PLANNER_RUNWAY_ROWS_MAX} open planner slots per UGC Deal, up from ${PLANNER_RUNWAY_ROWS_BASE}`,
]);

const REASONS: Readonly<Record<UpgradeTier, readonly string[]>> = Object.freeze({
  PRO: PRO_UPGRADE_REASONS,
  MAX: MAX_UPGRADE_REASONS,
});

export interface PlanUpgradeOffer {
  /** The tier being sold. Never the tier the creator is already on. */
  readonly tier: UpgradeTier;
  /** "Pro" / "Max". */
  readonly tierLabel: string;
  /**
   * WHICH TIERS A GATED PAGE IS ON, as a creator reads it: "Pro and Max" when
   * we are selling PRO, "Max" when we are selling MAX.
   *
   * ⛳ IT LIVES HERE, NOT IN THE COMPONENT (2026-09-06). It was an inline
   * `offer?.tier === "MAX" ? "Max" : "Pro and Max"` in PlanUpgradePrompt, and
   * `lib/__tests__/plan-pro-max-feature-parity.test.ts` caught it: that guard
   * refuses a MAX plan-literal in a component, because a control gated on MAX
   * while its server allows PRO is how PRO silently loses a feature it pays
   * for. The ternary was only choosing COPY, not gating — but the guard cannot
   * tell those apart from the outside, and it should not have to. Deriving the
   * string from the tier we are already selling removes the literal instead of
   * teaching the guard an exception.
   */
  readonly availableOnLabel: string;
  /** The imperative a button or a tooltip uses: "Upgrade to Pro". */
  readonly cta: string;
  /** Where it goes. Reuses the ONE upgrade destination the product exits to. */
  readonly action: PlanRefusalAction;
  /** True, derived, tier-correct sales lines. Never empty. */
  readonly reasons: readonly string[];
}

/**
 * The tier this creator should be sold, or `null` when there is nothing above
 * them. `null` for MAX and ADMIN.
 */
export function planUpgradeTier(plan: PlanTier): UpgradeTier | null {
  return UPGRADE_TIER_BY_PLAN[plan] ?? null;
}

/**
 * The whole offer for a plan, or `null` when no upgrade exists.
 *
 * ⚠️ `null` IS A RENDER INSTRUCTION: the caller must render NOTHING, not a
 * disabled button and not a generic "see the plans". A MAX creator shown any
 * upgrade affordance is the failure this module exists to stop.
 */
export function planUpgradeOffer(plan: PlanTier): PlanUpgradeOffer | null {
  const tier = planUpgradeTier(plan);
  if (!tier) return null;
  return {
    tier,
    tierLabel: TIER_LABEL[tier],
    availableOnLabel: AVAILABLE_ON_LABEL[tier],
    cta: `Upgrade to ${TIER_LABEL[tier]}`,
    action: PLAN_UPGRADE_ACTION,
    reasons: REASONS[tier],
  };
}
