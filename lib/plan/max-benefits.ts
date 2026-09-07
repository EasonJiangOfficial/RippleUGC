/**
 * lib/plan/max-benefits.ts — WHAT MAX GIVES YOU THAT NO AMOUNT OF MONEY BUYS
 * ON PRO.
 *
 * ═══ THE PROBLEM THIS MODULE ANSWERS ═══════════════════════════════════════
 * Owner, 2026-08-08, having modelled every usage volume against the shipped
 * ladder (LITE $49 · PRO $149 · MAX $349):
 *
 *   *"MAX IS DOMINATED BY 'PRO PLUS TOP-UPS' AT EVERY LEVEL OF USAGE."*
 *
 * The arithmetic is right, and the reason is structural: MAX's step-up over PRO
 * was almost entirely MORE FULFILMENT — 190 credits vs 90
 * (lib/credits/plans.ts) and 3 bundled boosted campaigns vs 1
 * (lib/plan/boosted-campaigns.ts). Both are CREDIT-DENOMINATED, and credits are
 * a fungible thing a PRO customer can simply buy more of. A tier whose entire
 * advantage is purchasable at the tier below it is a tier nobody should buy.
 *
 * ═══ WHAT THIS MODULE IS ═══════════════════════════════════════════════════
 * The single, enumerable, TESTABLE registry of MAX's entitlements that are
 * **NOT credit-denominated**, i.e. the ones a PRO customer cannot reach with a
 * top-up at any price. Each entry records four things a marketing bullet never
 * does, and which the guard in ./__tests__/max-benefits.test.ts checks:
 *
 *   `enforcedAt`      the module that actually refuses PRO. A benefit with no
 *                     enforcement point is a lie on a pricing page.
 *   `marginalCost`    what one more unit costs RIPPLE. `"none"` means our own
 *                     Postgres/compute on data we already hold. `"provider"`
 *                     means an external bill — those are real money and are
 *                     flagged so nobody reads this file as "all of MAX is free
 *                     to serve".
 *   `purchasable`     ALWAYS false, and PROVEN rather than asserted: the guard
 *                     cross-checks every entry against `CURRENT_BILLABLE_ACTIONS`
 *                     (lib/credits/rates.ts v3 = EDIT, PREMIUM_POST,
 *                     BOOSTED_CAMPAIGN). If a future rate table ever prices one
 *                     of these axes, the entry stops being a differentiator and
 *                     the guard says so.
 *   `takenFrom`       what LITE/PRO lost to make this exist. `"nothing"` for
 *                     every entry except `research-agent` — see the reversal
 *                     note below. The field exists precisely so a removal
 *                     cannot be recorded as an addition.
 *
 * ═══ THE ONE RULE, AND THE ONE TIME THE OWNER REVERSED IT ══════════════════
 * ⚠️ **DIFFERENTIATE UP, NEVER DOWN.** Owner, 2026-08-08, verbatim: *"DO NOT
 * TAKE ANYTHING AWAY FROM LITE OR PRO TO MAKE MAX LOOK BETTER. Every current
 * customer must be unaffected."* Entries `api-post-headroom`,
 * `view-refresh-headroom` and `planner-runway` all obey it: each is either (a)
 * headroom MAX already had, now merely marketed honestly, or (b) a NEW
 * allowance whose LITE/PRO value is byte-identical to what shipped before this
 * module existed.
 *
 * ⛔ **`research-agent` DOES NOT, AND THAT IS DELIBERATE.** Owner, 2026-08-31,
 * verbatim: *"Allow the new pro plan to have the inspiration page but don't
 * allow them to have the ripple agent"*. The Inspiration "AI Ask" agent WAS on
 * PRO (2026-08) and on LITE (2026-08-15) and has been taken away from both —
 * LITE moving with PRO because a cheaper tier cannot keep a feature the tier
 * above it is denied. That is a capability PRO used to have, so the rule above
 * is superseded FOR THIS ONE ENTRY by later, explicit owner direction.
 *
 * It is recorded, not hidden: its `takenFrom` is `"pro-and-lite-2026-08-31"`,
 * a value the type admits only so a removal can never be written down as
 * `"nothing"`. Everything else PRO and LITE hold — the whole inspiration
 * library (page, scraper, search, trending), Drive batch import, AI Video
 * Feedback, view refreshes, the corner help bot and /support — is untouched.
 * If a THIRD reversal ever arrives, add another dated member; do not reuse
 * this one, and never widen it to a bare `string`.
 *
 * That rule is why this is a registry rather than a `PlanLimit` field. A field
 * forces a value for every tier and invites "…and lower it for PRO"; a registry
 * of MAX-only additions makes taking something away a visibly different edit.
 *
 * ═══ WHY THIS RE-OPENS THE PRO/MAX PARITY RATCHET, AND HOW ═════════════════
 * `lib/__tests__/plan-pro-max-feature-parity.test.ts` forbade every MAX-only
 * gate in the tree. Its stated premise was: *"every account currently on PRO or
 * MAX sits on the SAME pre-V2 legacy plan at $49/mo. They pay the same, so they
 * must get the same."* The V2 ladder makes them $149 and $349 — the premise is
 * void for anyone who buys the new prices, and the owner has now directed the
 * opposite for MAX specifically.
 *
 * The ratchet is INVERTED, not deleted. Its remaining invariant is now: **no
 * capability PRO has today may become MAX-only WITHOUT a dated owner ruling
 * recorded in `takenFrom`.** Two of the three gates widened to PRO in 2026-08
 * (AI Video Feedback, Discord/Slack auto-feedback) are still asserted to be
 * `isProTierPlan`. The third, the Inspiration research agent, was pulled back
 * to MAX on 2026-08-31 by the ruling quoted above and is the sole exception.
 */
import { priceCredits } from "@/lib/credits/rates";
import { isMaxTierPlan, type Plan } from "@/lib/plan-entitlement";

/** What one more unit of a benefit costs RIPPLE. */
export type MarginalCost =
  /** Our own Postgres/compute on data we already store. ~$0. */
  | "none"
  /** An external bill per unit (Post-for-Me, RapidAPI, an LLM, the partner, an editor). */
  | "provider";

/**
 * What a lower tier gave up for a benefit.
 *
 * `"nothing"` is the rule and the default. Each other member is ONE dated owner
 * reversal, spelled out so a capability removal can never be recorded as an
 * addition, and so `git log -S` finds every one of them by name.
 */
export type TakenFrom =
  /** Purely additive: no LITE or PRO account lost anything. */
  | "nothing"
  /**
   * The Inspiration research agent, removed from PRO and LITE on 2026-08-31.
   * Owner: *"Allow the new pro plan to have the inspiration page but don't
   * allow them to have the ripple agent"*.
   */
  | "pro-and-lite-2026-08-31";

export interface MaxBenefit {
  /** Stable id — what the guard, the pricing surfaces and a report all use. */
  readonly id: string;
  /** Sentence-case marketing line. Must be true of the gate, not aspirational. */
  readonly label: string;
  /** The module that REFUSES a PRO account. Never a component. */
  readonly enforcedAt: string;
  readonly marginalCost: MarginalCost;
  /**
   * Can a PRO customer buy this with credits / a top-up? Always false — the
   * whole point. Proven against the live rate table by the guard.
   */
  readonly purchasable: false;
  /**
   * What LITE or PRO gave up for it. `"nothing"` everywhere except the one
   * owner-directed removal — see {@link TakenFrom}.
   */
  readonly takenFrom: TakenFrom;
  /** Why the cost claim is true, in one sentence. Read by the guard for length. */
  readonly costNote: string;
}

/**
 * ═══ PLANNER RUNWAY — THE ONE GENUINELY ZERO-COST ALLOWANCE ════════════════
 *
 * `ensureDailyRows` (lib/posts/ensure-daily-rows.ts) pre-creates EMPTY, fillable
 * `ScheduledPost` shells for each campaign's `dailyVideos`, and stops a campaign
 * accumulating them forever with an anti-runaway bound. That bound was a single
 * constant, `MAX_UNFILLED_AUTO_ROWS = 30`, whose own comment reads *"30 ≈ ten
 * days at 3/day"* — i.e. it was sized for a THREE-a-day creator.
 *
 * It is the same 30 for a MAX creator entitled to 100 API posts a day
 * (`PLAN_LIMITS.max.postsPerDay`), where it is not ten days of runway but about
 * two hours of one campaign. So the tier that pays the most hits a planner wall
 * the tier below it never reaches.
 *
 * MARGINAL COST: **none.** These are empty rows in our own Postgres — no video,
 * no targets, no publish job, explicitly skipped by the publish-recovery sweep.
 * They cost Ripple nothing until the creator fills one, at which point the
 * ordinary rail charges apply exactly as they do on PRO.
 *
 * LITE AND PRO ARE BYTE-IDENTICAL: {@link PLANNER_RUNWAY_ROWS_BASE} is the same
 * 30 the constant always was, and it is what every non-MAX tier resolves to.
 * This is purely additive.
 *
 * NOT PURCHASABLE: there is no `PLANNER_ROW` action in any rate table, current
 * or historical (lib/credits/rates.ts), so no top-up can raise it.
 */
export const PLANNER_RUNWAY_ROWS_BASE = 30;

/**
 * What one PREMIUM post PLATFORM TARGET costs, in credits — re-exported from
 * the live rate table (`priceCredits("PREMIUM_POST")`, lib/credits/rates.ts
 * v3) so the marketing surfaces can state the two rails truthfully without
 * importing the pricing engine into a client bundle, and without ever
 * re-typing the number.
 *
 * ⚠️ THIS IS A PER-PLATFORM UNIT PRICE SINCE 2026-08-12, NOT A POST'S TOTAL.
 * The owner's rate table prices `PREMIUM_POST` at 0.5 credits PER PLATFORM
 * (was 2 credits flat, regardless of platform count), so a whole post's cost
 * is `PREMIUM_POST_CREDITS * targetCount` — a marketing surface that shows
 * this number alone is showing the 1-platform floor ($0.50), not what a
 * multi-platform post costs (up to $2.00 at the 4-platform ceiling). The rate
 * is a margin choice either way: the partner bills $0.20 PER PLATFORM, and a
 * credit sells for $1.00, for a constant 60% margin at every fan-out.
 *
 * ⚠️ THIS MODULE DOES NOT SET IT AND MUST NEVER APPEAR TO. Read through,
 * never hard-code.
 */
export const PREMIUM_POST_CREDITS = priceCredits("PREMIUM_POST");

/**
 * MAX's runway. 120 = four times the base, which restores the constant's
 * ORIGINAL intent — *"≈ ten days"* of unfilled drafts — for a creator working
 * at roughly a dozen videos a day per campaign, rather than at three.
 *
 * It is deliberately NOT derived from `PLAN_LIMITS.max.postsPerDay`: that cap is
 * per USER across every campaign, while this bound is per CAMPAIGN, so tying
 * them together would multiply the runway by the campaign count — and campaigns
 * are unlimited on every sold tier. A flat, stated number is the honest shape.
 */
export const PLANNER_RUNWAY_ROWS_MAX = 120;

/**
 * Per-campaign cap on accumulated EMPTY unfilled planner drafts, by plan.
 *
 * ⚠️ EVERY NON-MAX TIER RETURNS {@link PLANNER_RUNWAY_ROWS_BASE}, WHICH IS THE
 * PRE-EXISTING CONSTANT. Do not "tidy" this into a per-tier record with smaller
 * numbers for LITE — that would be taking planner capacity away from a paying
 * customer to make a chart look better, which is the one thing this file forbids.
 *
 * ADMIN resolves through `isMaxTierPlan` (MAX + ADMIN), so operator accounts get
 * the larger runway too — the same direction every other unlimited-ADMIN rule in
 * the tree takes.
 */
export function plannerRunwayRows(plan: Plan): number {
  return isMaxTierPlan(plan)
    ? PLANNER_RUNWAY_ROWS_MAX
    : PLANNER_RUNWAY_ROWS_BASE;
}

/**
 * THE REGISTRY. Ordered by how much of the $200/month gap each one actually
 * carries, largest first — which is deliberately NOT the order of how impressive
 * they sound.
 */
export const MAX_ONLY_BENEFITS: readonly MaxBenefit[] = Object.freeze([
  {
    id: "api-post-headroom",
    label:
      "100 API posts a day, 40 more than Pro, and not buyable with credits",
    enforcedAt: "lib/plan.ts (canCreatePost → PLAN_LIMITS[plan].postsPerDay)",
    // ⚠️ HONEST: this one is NOT free to serve. Post-for-Me bills per post.
    // It is on the list because it is the single biggest NON-PURCHASABLE axis
    // MAX already had — the owner's domination model priced only the PREMIUM
    // rail, and the API rail is where the 40/day difference lives.
    marginalCost: "provider",
    purchasable: false,
    takenFrom: "nothing",
    costNote:
      "Post-for-Me bills Ripple per API post, so the extra 40/day is real cost, but it is already shipped, already owner-settled, and no credit price exists for it.",
  },
  {
    // ⛔ THE ONE ENTRY THAT WAS TAKEN, NOT ADDED. Owner, 2026-08-31: *"Allow the
    // new pro plan to have the inspiration page but don't allow them to have
    // the ripple agent"*. Placed at index 1 so `MAX_ONLY_BENEFIT_LABELS[0]`
    // still resolves to `api-post-headroom` for the MAX pricing card; the
    // card's `.slice(2)` moved to `.slice(3)` in lib/pricing-display.ts in the
    // same change, because MAX already prints "AI research agent" as its own
    // bullet and must not list it twice.
    id: "research-agent",
    label: 'The Inspiration research agent ("AI Ask"), and its planner writes',
    enforcedAt:
      "app/api/inspiration/ask/route.ts (requireResearchAgentUser → RESEARCH_AGENT_PLANS)",
    // ⚠️ HONEST: not free to serve. Every Ask is an LLM call we are billed for,
    // which is part of why it stopped being a $49-tier feature.
    marginalCost: "provider",
    purchasable: false,
    takenFrom: "pro-and-lite-2026-08-31",
    costNote:
      "Each question bills an LLM provider per query, so this is real per-use cost rather than headroom we already own; no credit rate table prices an ASK action, so no top-up reaches it from PRO or LITE.",
  },
  {
    id: "view-refresh-headroom",
    label: "5 daily view refreshes, 2 more than Pro",
    enforcedAt: "lib/refresh-cap.ts (claimDailyRefresh, both refresh routes)",
    marginalCost: "provider",
    purchasable: false,
    takenFrom: "nothing",
    costNote:
      "Each refresh spends metered RapidAPI provider budget (lib/scrape/*-budget.ts); the extra 2/day is real cost, but no credit price exists for it either.",
  },
  {
    id: "planner-runway",
    label: "Four times the planner runway: 120 open slots per UGC Deal, not 30",
    enforcedAt: "lib/posts/ensure-daily-rows.ts (plannerRunwayRows)",
    marginalCost: "none",
    purchasable: false,
    takenFrom: "nothing",
    costNote:
      "Empty ScheduledPost shells in our own Postgres: no video, no targets, no publish job, skipped by the recovery sweep. Costs Ripple nothing until filled.",
  },
]);

/** Look one up by id. Returns undefined for an unknown id (never throws). */
export function maxBenefit(id: string): MaxBenefit | undefined {
  return MAX_ONLY_BENEFITS.find((b) => b.id === id);
}

/**
 * The marketed lines, for the pricing surfaces. Derived from the registry so a
 * benefit cannot be advertised without an `enforcedAt` beside it.
 */
export const MAX_ONLY_BENEFIT_LABELS: readonly string[] = Object.freeze(
  MAX_ONLY_BENEFITS.map((b) => b.label),
);

/**
 * Does this plan hold the MAX-only, non-metered entitlements?
 *
 * A thin, NAMED wrapper over `isMaxTierPlan` on purpose. `isMaxTierPlan` is
 * documented as a tier-MEMBERSHIP question ("is this account MAX or better?"),
 * and the parity ratchet still forbids using it as an ad-hoc feature gate
 * scattered across the tree. Routing every MAX-only decision through this one
 * predicate keeps the call sites enumerable: the ratchet allows exactly this
 * module plus the two that define the primitive.
 */
export function hasMaxOnlyBenefits(plan: Plan): boolean {
  return isMaxTierPlan(plan);
}
