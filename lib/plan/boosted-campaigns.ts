/**
 * lib/plan/boosted-campaigns.ts — NORMAL vs BOOSTED CAMPAIGNS, AND WHAT EACH COSTS.
 *
 * ═══ THE OWNER'S MODEL (2026-08-08) ════════════════════════════════════════
 * A campaign is fulfilled one of two ways, and only one of them costs money:
 *
 *   NORMAL   API posting only (Post-for-Me). Costs Ripple **$0**. Therefore
 *            UNLIMITED on every plan, including LITE — there is no reason to
 *            ration something that is free to serve, and rationing it was the
 *            only thing `PLAN_LIMITS[plan].campaigns` had ever done.
 *   BOOSTED  The partner's phone farm warms the connected accounts up and posts
 *            by hand. Costs Ripple **$25 PER MONTH**, every month the campaign
 *            exists. PRO includes 1 and MAX includes 3; every EXTRA one costs
 *            the customer **50 credits per month** ($50 of credit for $25 of
 *            cost).
 *
 * ═══ ⚠️ THE PROVIDER IS NOT IN THE DOMAIN MODEL, DELIBERATELY ══════════════
 * The current provider is **Swello** (owner, 2026-08-08: *"autowarmup means
 * auto warmup through swello"*). That name appears in this sentence and nowhere
 * else in the tree: not in the Prisma enum (`CampaignFulfilment`), not in a
 * column, not in a type, not in a route, not in a credit action
 * (`PREMIUM_POST`). Three reasons, so this is a decision rather than a habit:
 *   1. a vendor name in an enum value or a column becomes a MIGRATION the day
 *      the owner switches partners, and switching fulfilment partners is a
 *      normal event in this business;
 *   2. this repo already has the object lesson — `autoEdit` was named for a
 *      machine pass that never existed and now means the opposite of what the
 *      owner says out loud;
 *   3. the sibling concept already follows the rule: Post-for-Me is documented
 *      as "the API rail" rather than named in the domain model.
 * User-facing COPY may say "warmed up and posted" in plain language. It must not
 * say "Swello" — the partner is the owner's supplier, not the creator's product.
 *
 * ⚠️ THIS IS NOT THE OLD IN-APP WARMUP. `PLAN_LIMITS[plan].warmupsPerDay`,
 * `EngagementSession`, `WarmupTask` and everything under lib/va/ are a DIFFERENT,
 * retiring product. Nothing here imports or revives any of it.
 *
 * ═══ WHY THIS MODULE EXISTS: A RECURRING COST WITH NO COUNTER ══════════════
 * Until 2026-08-08 every campaign was implicitly partner-fulfilled, with no
 * counter and no charge anywhere in the product — the owner's second-largest
 * cost line and the only completely unmetered one. 195 campaigns exist in
 * production and two creators run EIGHT apiece: $200/month of partner cost
 * against a $49/month subscription.
 *
 * The fix is structural, not a cap: splitting campaigns into NORMAL ($0) and
 * BOOSTED ($25) makes the cost OPT-IN. All 195 existing campaigns default to
 * NORMAL — see the migration, which adds the column with a default and writes
 * no rows — so the leak closes without touching a single customer.
 *
 * ═══ WHAT THIS MODULE DELIBERATELY DOES **NOT** DO ═════════════════════════
 * IT DOES NOT CHARGE. It knows the PRICE of an extra boosted campaign — 50
 * credits per month, the owner's number, read straight out of the rate table —
 * but nothing debits it, because a RECURRING per-resource charge is a driver
 * this repo does not have (the credit cycle grants; it does not bill). See
 * {@link BOOSTED_CAMPAIGN_CREDITS_PER_MONTH}. Nothing in the tree can set a
 * campaign to BOOSTED either, and that is correct while the charge is missing:
 * a boost that is granted without being billed is the exact cost leak this file
 * exists to close, pointing the other way.
 *
 * PURE: type-only Prisma import, no I/O, no `next/*`, and no Prisma runtime.
 * Safe in the Railway worker and in a client bundle — which matters, because
 * `lib/plan-features.ts` reads the inclusion counts to render a pricing card.
 * The database side is a shared WHERE fragment ({@link BOOSTED_CAMPAIGN_WHERE})
 * that callers spread into their own query, not a query this module runs.
 */
import type { Plan as PrismaPlan } from "@prisma/client";

import { creditsToCents } from "@/lib/credits/cash-value";
import { priceCredits } from "@/lib/credits/rates";
import { planTierFromDb, type PlanTier } from "@/lib/plan-tiers";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";

/**
 * The two ways a campaign is fulfilled. Mirrors the Prisma `CampaignFulfilment`
 * enum, re-declared here as a plain const so this module (and the client
 * bundles that import it) never pull the Prisma runtime in for two strings.
 */
export const CAMPAIGN_FULFILMENT = {
  /** API posting only. Free to serve, unlimited on every plan. */
  NORMAL: "NORMAL",
  /** The partner's phone farm: warm up, then post. $25/month of real cost. */
  BOOSTED: "BOOSTED",
} as const;

export type CampaignFulfilment =
  (typeof CAMPAIGN_FULFILMENT)[keyof typeof CAMPAIGN_FULFILMENT];

/**
 * What the partner charges the OWNER for ONE boosted campaign, per MONTH.
 *
 * A recurring cost, not a setup fee — which is why an abandoned boosted campaign
 * nobody deletes keeps costing money, and why the counting below is over LIVE
 * campaigns rather than over campaigns ever created.
 */
export const BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH = 2500;

/**
 * What a CUSTOMER pays for one EXTRA boosted campaign, per MONTH: **50 CREDITS**
 * (owner, 2026-08-08). A credit is $1 (lib/credits/cash-value.ts), so $50 of
 * credit against $25 of cost — $25 of margin per extra campaign, every month.
 *
 * ⚠️ PRICED IN CREDITS, NOT DOLLARS, AND THAT IS THE WHOLE INTEGRATION. It is a
 * real entry in the versioned rate table (`BOOSTED_CAMPAIGN`,
 * lib/credits/rates.ts) rather than a second Stripe product, so:
 *   · it is bought with the allotment the customer already has, with no
 *     checkout, no second subscription and no proration to reconcile;
 *   · a past charge stays explainable through `CreditLedgerEntry.rateVersion`
 *     like every other charge; and
 *   · the price cannot drift from what is debited, because this constant IS the
 *     rate table read back.
 *
 * ⚠️ 50 AND NOT 25 — THE MOST LOAD-BEARING NUMBER IN THIS FILE. At 25 credits a
 * boost would be exactly BREAK-EVEN ($25 of credit for $25 of cost), which makes
 * it instantly the worst thing a credit can buy: credits are fungible, so every
 * credit spent on a boost would return $0 of margin while the same credit spent
 * on an edit returns $0.125 and on a premium post $0.40. Pricing the thing the
 * owner most wants sold at zero margin is the trap. At 50 it returns $0.50 per
 * credit — the best rate in the table.
 *
 * ⚠️⚠️ NOTHING CHARGES IT YET, AND NOTHING PRETENDS TO. A boosted campaign is a
 * RECURRING monthly cost, and this repo has no recurring per-resource charge
 * driver — the credit cycle grants, it does not bill. So there is no debit for
 * this action anywhere, `boostedCampaignUsage` REPORTS an overage rather than
 * charging one, and nothing in the tree can set a campaign to BOOSTED in the
 * first place. The price is recorded now so that whoever writes that driver has
 * one number to read instead of a question to re-ask.
 */
export const BOOSTED_CAMPAIGN_CREDITS_PER_MONTH = priceCredits("BOOSTED_CAMPAIGN");

/**
 * Margin on one EXTRA boosted campaign, in cents. DERIVED from the credit price
 * and the partner's cost — never a fourth literal.
 */
export const BOOSTED_CAMPAIGN_MARGIN_CENTS =
  creditsToCents(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH) -
  BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH;

/**
 * Boosted campaigns INCLUDED in each tier's subscription price.
 *
 * Owner, 2026-08-08: PRO includes 1, MAX includes 3. Those are not rounding —
 * they are $25 and $75 a month of partner cost that the plan price carries
 * whether or not the customer ever uses them, and they are subtracted BEFORE
 * the credit allotment in the margin arithmetic (lib/credits/plans.ts). Moving
 * either one by one campaign moves that tier's floor by ~17 points on PRO.
 *
 * A `Record<PlanTier, …>` so a new tier is a compile error rather than an
 * unbudgeted zero — or, worse, an unbudgeted `undefined` that arithmetic turns
 * into `NaN` and a dashboard renders blank.
 *
 * FREE / LITE / ADMIN are 0 for the same structural reason they cannot reach the
 * premium rail at all (lib/plan/publish-routing.ts). LITE's 0 is the owner's
 * words — *"lite is only limited to api posting"* — and ADMIN's is the honest
 * "this tier does not buy partner campaigns", not a restriction.
 */
export const INCLUDED_BOOSTED_CAMPAIGNS: Readonly<Record<PlanTier, number>> =
  Object.freeze({
    FREE: 0,
    LITE: 0,
    PRO: 1,
    MAX: 3,
    ADMIN: 0,
  });

/** How many boosted campaigns this plan's price already covers (PRO 1, MAX 3). */
export function includedBoostedCampaigns(plan: PrismaPlan): number {
  return INCLUDED_BOOSTED_CAMPAIGNS[planTierFromDb(plan)];
}

/**
 * ⛳ HOW MANY BOOSTED CAMPAIGNS MAY THIS CREATOR RUN?
 *
 * `included + purchased add-ons`. Today that is `0 + 0` for everyone, because
 * the add-on has no Stripe price and therefore no purchase flow —
 * `purchasedAddOns` exists as an explicit parameter rather than being read from
 * somewhere so that the checkout unit has one obvious place to feed it, and so
 * that this function is honest about the fact that it is currently zero for a
 * REASON and not by omission.
 *
 * ⚠️ A PLAN THAT CANNOT REACH THE PREMIUM RAIL AT ALL GETS 0, WHATEVER IT
 * BOUGHT. LITE / FREE / ADMIN are not partner-fulfilled tiers
 * (lib/plan/publish-routing.ts), so an add-on attached to one of them entitles
 * nothing. That is the fail-safe direction: it can only ever refuse a boost, and
 * a boost that should not exist costs the owner $25/month forever.
 */
export function boostedCampaignEntitlement(
  plan: PrismaPlan,
  purchasedAddOns = 0,
): number {
  if (!isExternalHandoffPlan(plan)) return 0;
  return includedBoostedCampaigns(plan) + Math.max(0, purchasedAddOns);
}

/**
 * ⛳ THE COUNTING PREDICATE, WRITTEN DOWN ONCE.
 *
 * Spread this into the `where` of ANY query that counts a creator's BOOSTED
 * campaigns — the per-user count below AND the admin cost roll-up
 * (app/api/admin/usage/route.ts) both do, so a per-user figure and a fleet-wide
 * figure can never be measured over different populations.
 *
 * ⚠️ IT SELECTS `fulfilment`, WHICH DOES NOT EXIST IN THE DATABASE YET.
 * `prisma/migrations/20260809120000_campaign_fulfilment_type` is written and
 * deliberately NOT applied, so every query using this fragment fails at the
 * database until an operator deploys it. The one live caller catches that and
 * reports the roll-up as unavailable rather than 500ing.
 *
 * ═══ WHY THESE THREE CONDITIONS ════════════════════════════════════════════
 *   · `fulfilment: BOOSTED`   — the whole point. A NORMAL campaign costs $0 and
 *                               must never be counted against a paid entitlement.
 *   · `archivedAt: null`      — archiving is a soft, reversible hide
 *                               (lib/campaign-archive.ts). ⚠️ An archived boosted
 *                               campaign is assumed to be TORN DOWN at the
 *                               partner and therefore no longer billed. If that
 *                               is not operationally true, the owner is paying
 *                               $25/month for campaigns this counter cannot see
 *                               — flagged, because it is an operational fact
 *                               this repo cannot verify.
 *   · `masterCampaignId: null` — a JOINED brand/community program replica is not
 *                               the creator's own campaign; it never ate the
 *                               plan quota (owner bug, 2026-07-02) and must not
 *                               eat a boost entitlement either.
 */
export const BOOSTED_CAMPAIGN_WHERE = Object.freeze({
  fulfilment: CAMPAIGN_FULFILMENT.BOOSTED,
  archivedAt: null,
  masterCampaignId: null,
} as const);

/**
 * ⚠️ THERE IS DELIBERATELY NO `countBoostedCampaigns(userId)` HELPER HERE.
 *
 * The only live reader is the fleet-wide admin roll-up
 * (app/api/admin/usage/route.ts), which needs a `groupBy`, not N counts — and a
 * per-user helper with no caller is a function that gets written to a slightly
 * different predicate the first time somebody needs one. {@link
 * BOOSTED_CAMPAIGN_WHERE} is the shared piece, and a per-user count is one line
 * on top of it:
 *
 *   db.campaign.count({ where: { userId, ...BOOSTED_CAMPAIGN_WHERE } })
 *
 * Write that at the call site when the recurring-charge driver needs it, and it
 * is measured over the same population as everything else by construction.
 */

/** What a creator's boosted footprint costs, and how much of it they are entitled to. */
export interface BoostedCampaignUsage {
  /** Boosted campaigns actually running. */
  readonly activeCount: number;
  /** How many they may run (included + purchased). Zero for everyone today. */
  readonly entitledCount: number;
  /** Boosted campaigns beyond the entitlement. Never negative. */
  readonly overageCount: number;
  /**
   * What those extra boosted campaigns cost the OWNER per month, in cents.
   * A COST, never a charge: nothing bills a customer for it.
   */
  readonly unbilledCostCents: number;
  /**
   * Is this creator over their entitlement? True is NOT an error state and must
   * not block anything — it is a REPORTING flag for admin surfaces. Nothing can
   * create a boosted campaign yet, so it can only become true through an
   * operator action or a future purchase flow that forgot to check.
   */
  readonly overEntitled: boolean;
  /** Can this plan use the partner rail at all? False ⇒ it may not boost, ever. */
  readonly premiumRailEligible: boolean;
}

/**
 * Pure arithmetic over a count that has already been taken. Split from the query
 * so the numbers can be asserted without a database, and so an admin surface
 * that already holds a count does not re-query for it.
 *
 * Pass an **EFFECTIVE** plan (`effectivePlan(user)`), never the raw column — 135
 * of production's 140 MAX rows are trial-created and a lapsed trial still stores
 * MAX, which would credit a free-rider with a MAX entitlement.
 */
export function boostedCampaignUsage(
  plan: PrismaPlan,
  activeCount: number,
  purchasedAddOns = 0,
): BoostedCampaignUsage {
  const entitledCount = boostedCampaignEntitlement(plan, purchasedAddOns);
  const overageCount = Math.max(0, activeCount - entitledCount);
  return {
    activeCount,
    entitledCount,
    overageCount,
    unbilledCostCents: overageCount * BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH,
    overEntitled: overageCount > 0,
    premiumRailEligible: isExternalHandoffPlan(plan),
  };
}
