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
 *            the customer **30 credits per month** ($30 of credit for $25 of
 *            cost — owner 2026-08-26; it was 50 from 2026-08-08).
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
 * ═══ WHAT THIS MODULE DOES, AND WHAT ITS SIBLING DOES ══════════════════════
 * ⚠️ 2026-08-09 — THE CHARGE NOW EXISTS. Until this date this header said "IT
 * DOES NOT CHARGE … nothing in the tree can set a campaign to BOOSTED either",
 * and that was true and correct at the time: a boost granted without being
 * billed is the exact cost leak this file exists to close, pointing the other
 * way. Both halves shipped together:
 *
 *   · `lib/plan/boosted-campaign-billing.ts` — the Prisma side. Turning a
 *     campaign ON (and charging for it), turning it OFF, and the DAILY
 *     recurring-charge sweep that re-bills every period. That module owns the
 *     I/O; this one owns the POLICY it reads.
 *   · `app/api/campaigns/[id]/boost` — the creator's route: a quote before they
 *     confirm, the boost itself, and un-boosting.
 *
 * THIS module still performs no I/O and holds no Prisma runtime. What it gained
 * is the arithmetic the driver must not re-invent: {@link
 * boostedCampaignChargeKey} (the idempotency key — read its docblock before
 * touching anything in the charge path), {@link BOOSTED_CAMPAIGN_ORDER_BY} and
 * {@link splitBoostedCampaignRoster} (which campaigns are inside the inclusion),
 * {@link quoteCampaignBoost} (what one more costs) and {@link
 * BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST} (that un-boosting refunds nothing).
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
 * ⛳ THE CUSTOMER-FACING BENEFIT COPY FOR "BOOSTED" — ONE PLACE, so every
 * screen that offers or prices a boost (the slot picker, the fulfilment
 * choice, `BoostCampaignPanel`, …) says the SAME true thing instead of each
 * inventing its own.
 *
 * Owner, verbatim: "make sure people understand that a boosted campaign
 * allows them to auto-post and auto-warm up when they try to upgrade to a
 * boosted campaign across all the different screens." A price with no
 * benefit next to it reads as a tax — this exists so the benefit is never
 * missing.
 *
 * ⚠️ GROUNDED IN THIS FILE'S OWN HEADER (read it before editing either
 * string) — both traps below have bitten this repo before:
 *   · BOOSTED is a HUMAN partner operation ("warms up... and posts by
 *     hand"), never software automation. From the CUSTOMER's side it is
 *     hands-off, which is the honest thing to say — "automatic"/"bot" is
 *     not, and would misrepresent what they're paying for.
 *   · Never say "auto warmup" / "autoWarmup" — that name belongs to the
 *     DELETED in-app warmup product (`lib/posts/warmup-gate.ts`'s
 *     tombstone). Reusing it re-promises a product that no longer exists.
 *   · No internal vocabulary ("partner rail", "phone farm", "fulfilment") —
 *     those are our words, not the customer's. "The Ripple team" is the
 *     established customer-facing term for the same partner operation (see
 *     `ADMIN_CONTROLLED_CONNECT_MESSAGE`, lib/connected-account/admin-connect-policy.ts).
 *     This module still MUST NOT name the vendor — see the header above.
 */
/**
 * ⛳ "ON REAL PHONES" ADDED 2026-09-01. Owner: *"no one knows what an api is,
 * make sure its clear that normal auto posting is free, but posting and
 * warming up from real phones is only on boosted"*.
 *
 * WHY THE PHRASE IS "REAL PHONES" AND NOT THE OTHER TWO CANDIDATES. "Phone
 * farm" is our SUPPLY and is forbidden on a customer surface (pinned by
 * lib/__tests__/pricing-two-rails-honesty.test.ts). "A person" is true but
 * says nothing about why it beats the free rail. The DEVICE is the product
 * difference a creator can act on: a real handset, warmed up, is what the
 * platforms treat differently from a datacentre request.
 */
export const BOOSTED_BENEFIT_HEADLINE =
  "The Ripple team warms your accounts up on real phones and posts for you.";

/**
 * The hover copy on the boosted mark where it stands in for the old
 * "Managed by the Ripple team" text pill (owner, 2026-08-31, on the Your
 * Accounts screenshot: *"instead of managed by ripple team put the boosted
 * tag graphic on the card instead"*).
 *
 * The mark says "boosted". The pill also said WHO runs the account, which the
 * mark alone does not, so that half moves to the tooltip rather than being
 * dropped: the fact stays reachable, it just stops being a sentence repeated
 * on every card. Colon, never an em dash.
 */
export const BOOSTED_MANAGED_BY_RIPPLE =
  "Boosted: posted and warmed up for you by the Ripple team.";

export const BOOSTED_BENEFIT_POINTS = [
  "Posting is handled for you. Nothing to schedule or publish yourself.",
  "Your connected accounts are warmed up before they post.",
  // ⛔ "Editing is included." WAS THE THIRD BULLET AND IT WAS A LIE ABOUT THE
  // GATE. Owner, 2026-08-27: *"the auto editing isnt restricted to boosted
  // campaigns … its restricted to plan tier"*.
  //
  // Editing is a PLAN entitlement (`isExternalHandoffPlan` — Pro and Max), so
  // listing it as something boosting BUYS sold the wrong thing twice over: a
  // Pro creator already had it without boosting, and a Lite creator reading
  // this card would expect 30 credits to unlock it. See
  // `lib/editor/lite-editing-lock.ts`, where the boosted escape hatch this
  // bullet described was removed in the same change.
] as const;

/**
 * What the partner charges the OWNER for ONE boosted campaign, per MONTH.
 *
 * A recurring cost, not a setup fee — which is why an abandoned boosted campaign
 * nobody deletes keeps costing money, and why the counting below is over LIVE
 * campaigns rather than over campaigns ever created.
 */
export const BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH = 2500;

/**
 * What a CUSTOMER pays for one EXTRA boosted campaign, per MONTH: **30 CREDITS**
 * (owner, 2026-08-26: *"for extra boosted campaigns make it 30"*; it was 50 from
 * 2026-08-08). A credit is $1 (lib/credits/cash-value.ts), so $30 of credit
 * against $25 of cost — $5 of margin per extra campaign, every month.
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
 * ⚠️ ABOVE 25, AND THAT IS THE FLOOR THIS NUMBER MUST CLEAR. At 25 credits a
 * boost would be exactly BREAK-EVEN ($25 of credit for $25 of cost), which makes
 * it instantly the worst thing a credit can buy: credits are fungible, so every
 * credit spent on a boost would return $0 of margin while the same credit spent
 * on an edit returns $0.125. Pricing the thing the owner most wants sold at zero
 * margin is the trap. At 30 it returns ~$0.167 per credit (a 20% markup — $5 of
 * margin a month per campaign). Through v2 the price was 50 and this paragraph
 * read "50 AND NOT 25", quoting $0.50 per credit at a 100% markup; the owner cut
 * it to 30 on 2026-08-26 and the break-even argument is the half that survived
 * unchanged. If the partner's cost ever rises above $30, this goes loss-making
 * and {@link BOOSTED_CAMPAIGN_MARGIN_CENTS} goes negative.
 *
 * ⚠️ NO LONGER THE BEST RATE IN THE TABLE, AND THAT IS FINE — BECAUSE THE TWO
 * NO LONGER COMPETE. Through v2 this paragraph said 50 credits was the best
 * per-credit return anywhere — true when `PREMIUM_POST` was a flat 2 credits
 * (40% margin), and it mattered because a customer's credit could go to
 * either action, so pricing the boost second-best would have made it the
 * worse thing to spend a credit on. Since 2026-08-12's per-platform pricing
 * (`PREMIUM_POST` at 0.5 credits/platform, lib/credits/rates.ts v3) that
 * action returns a CONSTANT 60% per credit, ahead of a boost's ~17% (it was 50%
 * until the 2026-08-26 cut to 30) — which
 * would still be the inverted-incentive problem, EXCEPT that the SAME date
 * gated `PREMIUM_POST` behind a boosted campaign (owner, verbatim: *"premium
 * posts are boosted posts from boosted campaigns enabled, if it's a normal
 * campaign it shouldnt allow the premium boosted posting"* —
 * `lib/plan/publish-routing.ts`'s `campaignBoosted` gate). A credit can no
 * longer choose between the two: buying ANY premium post requires the boost
 * FIRST, so the boost is the entitlement and the premium post is what it
 * buys, not a competing purchase. Ranking them against each other is now the
 * wrong question — the above-25 argument above is the one that still holds,
 * because it only ever compared against break-even, never against
 * PREMIUM_POST's rank.
 *
 * ⚠️⚠️ THIS IS NOW CHARGED, AND IT IS THE ONLY RECURRING CHARGE IN THE REPO.
 * Until 2026-08-09 this paragraph read "NOTHING CHARGES IT YET, AND NOTHING
 * PRETENDS TO". `lib/plan/boosted-campaign-billing.ts` is the driver that closed
 * that gap: it debits this number ONCE PER (campaign, billing period), keyed by
 * {@link boostedCampaignChargeKey} so a second tick in the same period writes
 * nothing. Two things did NOT change and are worth stating because they are the
 * usual place this goes wrong:
 *   · `boostedCampaignUsage` below still REPORTS. It is the admin roll-up's
 *     arithmetic over the OWNER's cost in cents; it is not the charge, it never
 *     gates anything, and `overEntitled` is not an error state.
 *   · the price is still read out of the rate table rather than restated, so
 *     what a creator is QUOTED before they confirm and what the driver DEBITS a
 *     month later are one number by construction.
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
 * ⛳⛳ TWO NUMBERS, NOT ONE. READ BOTH NAMES BEFORE YOU USE EITHER.
 *
 * Owner, 2026-08-31, verbatim: *"no for pro it's 1 boosted campaign included,
 * with a ceiling of 3"*.
 *
 *   · {@link INCLUDED_BOOSTED_CAMPAIGNS} — HOW MANY ARE **FREE** with the plan.
 *   · {@link BOOSTED_CAMPAIGN_CEILING}   — HOW MANY THEY MAY **HAVE AT ALL**.
 *
 * PRO is 1 free and a ceiling of 3: the 2nd and 3rd are SOLD at
 * {@link BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits a month each, and the 4th
 * is refused with "upgrade to Max".
 *
 * ⛳ MAX IS 3 FREE AND **NO CEILING** — owner, 2026-08-31, verbatim: *"for the
 * max bounds I mean 3 boosted ugc deals are included in the subscription, and
 * the user can spend credits to do new ones for unlimited amount after that
 * theres no cap of how many they can pay for"*. So MAX is the tier where the
 * two numbers are MOST different: a plain 3 here, `Infinity` in the ceiling.
 *
 * ⛔ A REVISION EARLIER THE SAME DAY SET MAX'S **INCLUSION** TO `Infinity` TOO.
 * That made every MAX boost free and unbounded — nothing was ever debited, and
 * the partner cost had no upper bound at all, which is the exact shape of loss
 * the PRO note below describes. With 3 included, each MAX deal past the 3rd is
 * REVENUE (30 credits = $30 against $25 of partner cost), so the tier funds its
 * own growth instead of leaking on it.
 *
 * ⛔ A PREVIOUS REVISION OVERLOADED THE INCLUSION AS THE CEILING (PRO 3 free,
 * nothing sellable past it). That made PRO LOSS-MAKING — $149 − $75 of bundled
 * partner cost − $78.75 of editor pay = −$4.75/month — and deleted the boost
 * -time debit. Both halves are undone. Do not merge these two constants again:
 * "free" and "allowed" are different questions and they have different answers
 * on exactly the tier that pays the bills.
 *
 * ⚠️ THIS IS REAL MONEY, NOT A MARKETING NUMBER.
 * `BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH` is $25/month PAID TO THE PARTNER per
 * campaign, whether or not the customer uses the slot, and the INCLUDED count
 * (never the ceiling) is what is subtracted BEFORE the credit allotment in the
 * margin arithmetic (lib/credits/plans.ts):
 *   · PRO carries $25/month of partner cost per subscriber. The 2nd and 3rd
 *     campaigns are REVENUE (30 credits = $30 against $25 of cost), not cost.
 *   · MAX carries $75/month of partner cost per subscriber (3 x $25) against a
 *     $349 price. Everything past the 3rd is REVENUE, not cost, at the same 30
 *     credits = $30 against $25. MAX's CEILING is still unbounded — the owner's
 *     *"theres no cap of how many they can pay for"* — but "unbounded" now
 *     describes what they may BUY, never what the subscription gives away.
 *
 * A `Record<PlanTier, …>` so a new tier is a compile error rather than an
 * unbudgeted zero — or, worse, an unbudgeted `undefined` that arithmetic turns
 * into `NaN` and a dashboard renders blank.
 *
 * FREE / LITE are 0 for the same structural reason they cannot reach the premium
 * rail at all (lib/plan/publish-routing.ts). LITE's 0 is the owner's words —
 * *"lite is only limited to api posting"*.
 *
 * ⛳ ADMIN IS `Infinity` — owner, 2026-08-26: *"admin should be able to create
 * unlimited boosted campaigns"*. It previously read 0 with a comment calling
 * that "the honest 'this tier does not buy partner campaigns'". That reasoning
 * was about BUYING; ADMIN is Ripple's own staff tier and needs to create
 * partner campaigns without a purchase, which is the opposite conclusion from
 * the same premise.
 *
 * `Infinity` is this file's neighbour idiom for unlimited — see
 * `PLAN_LIMITS[*].campaigns` in lib/plan-features.ts, which is `Infinity` for
 * the same "costs Ripple nothing to allow" reason.
 *
 * ⚠️ `Infinity` DOES NOT SURVIVE JSON — it serialises to `null`. Any route that
 * ships this number to a client must map it explicitly, the way
 * `batchGateRemaining` does for the day cap. Do not let it serialise by
 * accident: a client doing `?? 0` on the far side would then show an admin
 * zero included campaigns, which is exactly backwards.
 */
export const INCLUDED_BOOSTED_CAMPAIGNS: Readonly<Record<PlanTier, number>> =
  Object.freeze({
    FREE: 0,
    LITE: 0,
    PRO: 1,
    MAX: 3,
    ADMIN: Infinity,
  });

/**
 * ⛳ THE CEILING — the most boosted campaigns a tier may hold, free or paid.
 *
 * Owner, 2026-08-31: *"no for pro it's 1 boosted campaign included, with a
 * ceiling of 3"*, and earlier the same day *"Once they meet the three, then
 * obviously make them upgrade to max, which is unlimited boosted campaigns"*.
 *
 * ⛔ NOT THE SAME QUESTION AS {@link INCLUDED_BOOSTED_CAMPAIGNS}. That one says
 * what the subscription price already carries; this one says where the product
 * stops selling. Between the two there is a PAID band — PRO's 2nd and 3rd
 * campaigns, {@link BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits a month each,
 * recurring. Past the ceiling there is nothing to sell and the answer is Max.
 *
 * ⚠️ EVERY TIER'S CEILING IS ≥ ITS INCLUSION, and a test pins that. A ceiling
 * BELOW an inclusion would entitle a creator to free campaigns they are then
 * refused, which is the one shape of this pair that cannot be true.
 */
export const BOOSTED_CAMPAIGN_CEILING: Readonly<Record<PlanTier, number>> =
  Object.freeze({
    FREE: 0,
    LITE: 0,
    PRO: 3,
    MAX: Infinity,
    ADMIN: Infinity,
  });

/** How many boosted campaigns this plan's price already covers, FREE (PRO 1, MAX 3). */
export function includedBoostedCampaigns(plan: PrismaPlan): number {
  return INCLUDED_BOOSTED_CAMPAIGNS[planTierFromDb(plan)];
}

/** The most boosted campaigns this plan may hold at all, free + paid (PRO 3, MAX unbounded). */
export function boostedCampaignCeiling(plan: PrismaPlan): number {
  return BOOSTED_CAMPAIGN_CEILING[planTierFromDb(plan)];
}

/**
 * ⛳⛳ THE THREE FUNCTIONS THAT KEEP `Infinity` HONEST. Use them; never print or
 * `JSON.stringify` an allowance raw.
 *
 * MAX became unlimited on 2026-08-31, so this number now crosses the wire on a
 * PAYING tier — before that only ADMIN was `Infinity` and the hazard was
 * mostly theoretical. `JSON.stringify(Infinity)` is `null`, and a client doing
 * `?? 0` on the far side then shows a MAX subscriber ZERO included campaigns,
 * which is exactly backwards. `${Infinity}` in a template literal prints the
 * word "Infinity", and "3 of Infinity" is not a sentence anyone should read.
 *
 * So: {@link includedCountForWire} at every `NextResponse.json` boundary,
 * {@link isUnlimitedIncluded} for the branch, {@link formatIncludedCount} for
 * the label. `null` IS the wire spelling of unlimited — it is never "unknown"
 * and never zero.
 */
export function isUnlimitedIncluded(count: number | null): boolean {
  return count === null || !Number.isFinite(count);
}

/** `Infinity` → `null` (unlimited). Every other number passes through. */
export function includedCountForWire(count: number): number | null {
  return Number.isFinite(count) ? count : null;
}

/** How an allowance READS. Never "Infinity", never "null", never "0 of null". */
export function formatIncludedCount(count: number | null): string {
  return isUnlimitedIncluded(count) ? "Unlimited" : String(count);
}

/**
 * ⛳ THE ONE SENTENCE A CREATOR AT THEIR CEILING READS — server refusal and
 * client label, from one function so they cannot drift.
 *
 * ⛔ IT TAKES THE **CEILING**, NOT THE INCLUSION. A PRO creator reaching this
 * has 3 boosted UGC Deals: one free and two they PAID for. Telling them "your
 * plan includes 1 and you are using all of them" would be false twice over.
 * Pass {@link BOOSTED_CAMPAIGN_CEILING}'s number.
 *
 * It NAMES THE WAY OUT, because past the CEILING the owner's answer is an
 * upgrade and not a price: *"Once they meet the three, then obviously make
 * them upgrade to max, which is unlimited boosted campaigns"* (2026-08-31).
 * ⛔ Never add a credit figure or a top-up prompt to it — the paid band is
 * BELOW the ceiling and this sentence is only ever shown above it.
 */
export function planBoostCapMessage(ceilingCount: number): string {
  const deals = ceilingCount === 1 ? "boosted UGC Deal" : "boosted UGC Deals";
  return (
    `Your plan allows up to ${ceilingCount} ${deals} and you are using all of them. ` +
    "Upgrade to Max for unlimited boosted UGC Deals."
  );
}

/**
 * ═══ THE TRIAL'S BOOSTED-CAMPAIGN CAP (owner, 2026-08-14, verbatim: "cap it
 * to 1 boosted for trial") ═══════════════════════════════════════════════════
 *
 * A trial-funded account resolves `effectivePlan` to MAX (lib/plan-entitlement.ts),
 * so without this it inherits MAX's FULL inclusion — real partner cost, not a
 * marketing number: `BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH` (below) is
 * $25/month PER campaign, against a trial the owner otherwise budgets at
 * $17.50 of editor pay (5 edits × `EDITOR_PAY_RATE_CENTS_V3`,
 * lib/trial-gate.ts). That is the leak this constant closes.
 *
 * ⛔⛔ AND IT MATTERS FAR MORE SINCE 2026-08-31, WHEN MAX BECAME UNLIMITED.
 * The inclusion this cap clamps is no longer 3 (a $75/month leak) — it is
 * `Infinity` (an UNBOUNDED one). `Math.min(Infinity, 1)` is 1, so the clamp
 * still holds exactly as written; what changed is the size of the hole it is
 * the only thing standing in front of. ⛔ Never let a trial read
 * `includedBoostedCampaigns` without this clamp.
 *
 * ⚠️ 1, NOT 0. One boosted campaign is what makes "auto-warmup" REACHABLE AT
 * ALL: `isExternalHandoffPlan` (the premium rail) also requires the post's
 * campaign to be `campaignBoosted` (lib/plan/publish-routing.ts), so a trial
 * account with ZERO boosted campaigns could never demonstrate the auto-warmup
 * capability the owner explicitly promises the trial ("auto-posting,
 * auto-warm up, and auto editing"). 1 is the floor that keeps that promise
 * while cutting the worst-case exposure from $75/month to $25/month — two
 * thirds of the leak, without breaking the product.
 */
export const TRIAL_BOOSTED_CAMPAIGN_CAP = 1;

/**
 * ⛳ HOW MANY BOOSTED CAMPAIGNS MAY THIS CREATOR RUN?
 *
 * `included + purchased add-ons`, clamped to {@link TRIAL_BOOSTED_CAMPAIGN_CAP}
 * for a trial-funded account. Today `purchasedAddOns` is `0 + 0` for everyone
 * (no Stripe price exists for the add-on yet) — `purchasedAddOns` exists as an
 * explicit parameter rather than being read from somewhere so that the
 * checkout unit has one obvious place to feed it, and so that this function is
 * honest about the fact that it is currently zero for a REASON and not by
 * omission.
 *
 * ⚠️ A PLAN THAT CANNOT REACH THE PREMIUM RAIL AT ALL GETS 0, WHATEVER IT
 * BOUGHT. LITE / FREE / ADMIN are not partner-fulfilled tiers
 * (lib/plan/publish-routing.ts), so an add-on attached to one of them entitles
 * nothing. That is the fail-safe direction: it can only ever refuse a boost, and
 * a boost that should not exist costs the owner $25/month forever.
 *
 * @param creditMetered ⚠️ THE NAME IS HISTORICAL. The question it asks is
 *   "is this a REAL account rather than a free trial?", and the trial cap is
 *   the only thing it drives.
 *
 *   ⛔ DO NOT PASS `isCreditMeteredUser(user)`. PASS `!isTrialFunded(user)`
 *   (lib/trial-gate.ts), or `!trialFunded` from `requireCreatorWithPlan`.
 *
 *   Until 2026-08-31 the two were the same value: a trial was outside the
 *   credit system, so `isCreditMeteredUser` was false for exactly the trial
 *   cohort and doubled as the trial signal. The owner then put the trial back
 *   ON credits (*"trial is run out of time"* / *"but still issue credits"* —
 *   lib/credits/plans.ts), so `isCreditMeteredUser` is now TRUE for a trialing
 *   MAX and answering this question with it would silently delete the cap: a
 *   trial would get MAX's full inclusion of three boosted campaigns, each with
 *   a real partner cost, reversing the 2026-08-14 ruling *"cap it to 1 boosted
 *   for trial"* without anyone deciding to.
 *
 *   Defaults to `true` (the pre-2026-08-14 behaviour: no cap) so a caller that
 *   has not been updated is unchanged rather than newly, silently capped.
 */
export function boostedCampaignEntitlement(
  plan: PrismaPlan,
  purchasedAddOns = 0,
  creditMetered = true,
): number {
  if (!isExternalHandoffPlan(plan)) return 0;
  const total = includedBoostedCampaigns(plan) + Math.max(0, purchasedAddOns);
  return creditMetered ? total : Math.min(total, TRIAL_BOOSTED_CAMPAIGN_CAP);
}

/**
 * ⛳ HOW MANY BOOSTED CAMPAIGNS MAY THIS CREATOR HAVE **AT ALL** — free ones
 * plus the paid band above them. The sibling of
 * {@link boostedCampaignEntitlement}, over {@link BOOSTED_CAMPAIGN_CEILING}
 * instead of {@link INCLUDED_BOOSTED_CAMPAIGNS}.
 *
 * ⛔ NEVER FEED THIS TO `splitBoostedCampaignRoster`. That function decides
 * which campaigns are FREE, and the free count is the INCLUSION. Passing the
 * ceiling there would hand a PRO creator three free campaigns and re-create the
 * loss-making revision this pair exists to prevent.
 *
 * Same trial clamp, same fail-safe direction: a plan that cannot reach the
 * premium rail gets 0 whatever it bought, and a trial-funded account is
 * clamped to {@link TRIAL_BOOSTED_CAMPAIGN_CAP} so its CEILING can never
 * exceed the one campaign the trial is budgeted for.
 */
export function boostedCampaignCeilingEntitlement(
  plan: PrismaPlan,
  purchasedAddOns = 0,
  creditMetered = true,
): number {
  if (!isExternalHandoffPlan(plan)) return 0;
  const total = boostedCampaignCeiling(plan) + Math.max(0, purchasedAddOns);
  return creditMetered ? total : Math.min(total, TRIAL_BOOSTED_CAMPAIGN_CAP);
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
 *                               (lib/campaign-archive.ts). ✅ SETTLED BY THE
 *                               OWNER, 2026-09-06, verbatim: *"For archived
 *                               boosted campaigns they shouldn't be charged and
 *                               it should not count against the included
 *                               boosted campaigns."* An archived boosted UGC
 *                               deal is TORN DOWN at the partner: not billed by
 *                               the recurring charge, and not counted against
 *                               `INCLUDED_BOOSTED_CAMPAIGNS`. This line is what
 *                               makes both true, and it is now a RULING, not an
 *                               assumption — do not re-open it. (It previously
 *                               read as a flagged ASSUMPTION warning that the
 *                               owner might be paying $25/month for campaigns
 *                               this counter cannot see. They are not; the
 *                               teardown is real.) Pinned by
 *                               lib/plan/__tests__/boosted-campaign-billing.test.ts's
 *                               "⛔ an ARCHIVED boosted campaign is neither
 *                               counted nor charged".
 *
 * ═══ ⚠️ `masterCampaignId: null` WAS HERE AND IS DELIBERATELY GONE ═════════
 * It excluded JOINED brand/community program replicas, on the argument that a
 * replica "is not the creator's own campaign". Owner ruling 2026-08-26,
 * verbatim: *"im telling you this is wrong you should be able to choose normal
 * vs boosted how else would it become boosted, you would have to upgrade it on
 * the page"*. A joined UGC Deal can now be boosted.
 *
 * ⛔ AND THE MOMENT IT CAN, IT MUST BE COUNTED HERE. This fragment is what
 * measures a creator's boosted deals against their plan entitlement (Pro 1
 * free with a ceiling of 3, Max unlimited). Leaving the exclusion in while making joined deals boostable would
 * have made every joined deal a FREE, UNCOUNTED partner-run campaign that the
 * owner pays for and never bills. One rule, one counter: a boosted joined deal
 * counts exactly like any other boosted deal, everywhere this fragment is
 * spread — entitlement counting, the admin roll-up, the recurring charge, the
 * partner-call queue and the onboarding roadmap.
 */
export const BOOSTED_CAMPAIGN_WHERE = Object.freeze({
  fulfilment: CAMPAIGN_FULFILMENT.BOOSTED,
  archivedAt: null,
} as const);

/**
 * ⛳ THE ADMIN-VISIBILITY PREDICATE — "is this deal boosted AT ALL", archived or
 * not. THE SECOND OF EXACTLY TWO BOOSTED PREDICATES. READ THIS BEFORE PICKING.
 *
 * ═══ WHICH ONE DO I WANT? ═══════════════════════════════════════════════════
 *   · Money, entitlement, anything a creator is billed or credited for
 *     ⇒ {@link BOOSTED_CAMPAIGN_WHERE}. It carries `archivedAt: null`, and per
 *     the owner's 2026-09-06 ruling an archived boosted deal is torn down at the
 *     partner: never charged, never counted. Its five consumers are entitlement
 *     counting (app/api/campaigns/boosted-picker), the admin cost roll-up
 *     (app/api/admin/usage), the recurring charge
 *     (lib/plan/boosted-campaign-billing), the partner-call queue
 *     (app/api/creator/partner-call + app/api/admin/partner-calls) and the
 *     onboarding roadmap (lib/creator/onboarding-roadmap). ⛔ ALL FIVE KEEP IT.
 *   · An admin STARING AT A LIST of deals whose partner handles staff still own
 *     ⇒ THIS ONE. Archiving hides a deal from the creator; it does not hand the
 *     partner-run accounts back. Filtering the admin list on the MONEY predicate
 *     made an archived boosted deal vanish from `/api/admin/campaigns/boosted`
 *     entirely, so staff lost sight of accounts they are still responsible for
 *     detaching. Owner ruling 2026-09-06.
 *
 * ⛔ IT IS NOT A BILLING PREDICATE AND MUST NEVER BECOME ONE. Spreading it into
 * a `count` that feeds an entitlement, a charge or a quote re-bills every deal
 * the ruling above says is torn down. If you are reaching for it inside
 * lib/plan/boosted-campaign-billing.ts, you have the wrong one.
 *
 * ⛔ AND IT MUST NEVER BE COUNTED TOGETHER WITH LIVE ONES. Any surface using it
 * has to MARK the archived rows (the picker renders an "Archived" badge and
 * sorts them last) — an archived deal silently mixed into a live count is the
 * same lie in the other direction.
 *
 * ⚠️ Same undeployed-`fulfilment` caveat as its sibling: selecting on it throws
 * P2022 until the migration is applied, so every caller must fail closed.
 */
export const BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE = Object.freeze({
  fulfilment: CAMPAIGN_FULFILMENT.BOOSTED,
} as const);

/**
 * ⛔ THE PENDING-BOOST DATABASE FRAGMENT — LEGACY ROWS ONLY, AS OF 2026-08-31.
 *
 * Owner, verbatim: *"what is pending boost"*, *"that shoudlnt be a thing"*.
 * The pending state is RETIRED: `boostCampaign` charges immediately and
 * `Campaign.boostRequestedAt` is never written again. See that column's schema
 * doc for the full supersession note.
 *
 * ⛔ IT IS NOT A LABEL AND IT IS NOT A GATE. Its ONE surviving reader is the
 * admin partner-call queue's read-only "waiting" list, which exists so the
 * handful of rows stranded by the old flow (creators who chose boosted, were
 * refused, and were never charged) stay VISIBLE to staff instead of vanishing.
 * Those campaigns are plain NORMAL campaigns their creator can boost at any
 * time. ⛔ Never auto-boost them — nobody completed that purchase.
 *
 * ⛔ NEVER FOLD IT INTO `BOOSTED_CAMPAIGN_WHERE`. That fragment answers "is the
 * owner being billed $25/month for this deal, and does it eat a plan-included
 * slot?" and the answer here is NO. The two are DISJOINT on `fulfilment` by
 * construction, so no query can double-count.
 */
export const PENDING_BOOST_CAMPAIGN_WHERE = Object.freeze({
  fulfilment: { not: CAMPAIGN_FULFILMENT.BOOSTED },
  boostRequestedAt: { not: null },
  archivedAt: null,
} as const);

/**
 * "Show this deal on the partner-run rail" — the ONE predicate every
 * creator-facing boosted surface reads.
 *
 * ⛳⛳ IT READS `fulfilment` AND NOTHING ELSE, AND THAT IS THE WHOLE POINT
 * (owner, 2026-08-31: *"voice cursor is a boosted campaign what do you
 * mean pending"*, *"boosted status doesnt depend on social media account
 * connection ... and it doesnt depend on jumping on a call"*).
 *
 * ⚠️ THE BUG THIS CLOSES. Until 2026-08-31 this also returned true for
 * `boostRequestedAt != null`, so the UGC Deal page rendered
 * "FULFILMENT: Boosted" with a BOOSTED badge for a campaign whose `fulfilment`
 * was NORMAL — a screen asserting a fact the database contradicted. Adding a
 * second input to this predicate is exactly how that returns. There is only
 * one question and `fulfilment` is the only column that answers it.
 */
export function isPartnerRailCampaign(campaign: {
  readonly fulfilment?: string | null;
}): boolean {
  return campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED;
}

/**
 * ⚠️ THERE IS DELIBERATELY NO `countBoostedCampaigns(userId)` HELPER HERE.
 *
 * The live readers are the fleet-wide admin roll-up
 * (app/api/admin/usage/route.ts), which needs a `groupBy` rather than N counts,
 * and the recurring-charge driver (lib/plan/boosted-campaign-billing.ts), which
 * needs the ROWS (it must know WHICH campaigns are inside the inclusion — see
 * {@link BOOSTED_CAMPAIGN_ORDER_BY}) rather than a count. A per-user count
 * helper would serve neither, and a helper with no caller is a function that
 * gets rewritten to a slightly different predicate the first time somebody
 * needs one. {@link BOOSTED_CAMPAIGN_WHERE} is the shared piece, and a per-user
 * count is one line on top of it:
 *
 *   db.campaign.count({ where: { userId, ...BOOSTED_CAMPAIGN_WHERE } })
 *
 * measured over the same population as everything else by construction.
 */

/**
 * ⛳ FIRST COME, FIRST FREE — the order the inclusion is handed out in.
 *
 * A PRO creator includes ONE boosted campaign. If they run three, exactly one is
 * free and two cost 30 credits each — and SOMETHING has to decide which one is
 * the free one, every month, deterministically. This is that rule: the campaign
 * BOOSTED EARLIEST holds the free slot, ties broken by id.
 *
 * ⚠️ WHY `boostedAt` AND NOT `createdAt`. They differ, and the difference is the
 * user's money. Under `createdAt`, boosting a campaign made LAST YEAR would
 * insert it at the FRONT of the queue and displace a campaign that had held the
 * free slot for months into the paid tier — so a creator adding a boost would
 * silently start paying for a campaign that was free yesterday, and the "what
 * will this cost" preview they were shown a second earlier would already be
 * wrong. `boostedAt` is monotonic in the only act that matters (turning boosting
 * ON), so a NEW boost can only ever land at the BACK of the queue and can only
 * ever charge for ITSELF.
 *
 * The consequence is the one people expect for a campaign that has NEVER been
 * charged: un-boosting an OLD, still-free campaign PROMOTES the next
 * never-charged one into the free slot for the following period.
 *
 * ⚠️ 2026-08-14 — THIS ORDERING NO LONGER GOVERNS A CAMPAIGN THAT HAS BEEN
 * CHARGED. Owner, verbatim: *"boosted is campaign level after you pay for
 * additional boosted campaigns it doesnt transfer to another campaign"*. Under
 * boostedAt-only ordering, un-boosting a DIFFERENT, older campaign shrinks the
 * live roster and can slide an already-PAID campaign back into the free
 * bucket by pure arithmetic — the paid slot silently "transfers" from the
 * campaign that bought it to whichever campaign the reshuffled count now
 * favours. {@link splitBoostedCampaignRoster}'s new `stickyPaidIds` parameter
 * is the fix: a campaign the ledger shows was ALREADY CHARGED during its
 * current boost streak is pinned chargeable and is excluded from this
 * ordering's free-slot race, in both directions — it can never re-enter the
 * inclusion by another campaign's departure, and it can never block a
 * never-charged campaign from claiming a slot it never itself occupied. See
 * `stickyPaidCampaignIds` (lib/plan/boosted-campaign-billing.ts) for how that
 * set is derived from `CreditLedgerEntry` — no schema change, because the
 * ledger already records "this campaign was charged this period" via
 * {@link boostedCampaignChargeKey}.
 */
export const BOOSTED_CAMPAIGN_ORDER_BY = Object.freeze([
  Object.freeze({ boostedAt: "asc" } as const),
  Object.freeze({ id: "asc" } as const),
] as const);

/**
 * `CreditLedgerEntry.refType` for every boosted-campaign charge.
 *
 * A named constant rather than a string literal at the call site for the same
 * reason `EDIT_REQUEST_REF_TYPE` is one: `refId` + `refType` are the identity a
 * REFUND is bounded over (lib/credits/refund.ts), so a charge written under a
 * typo'd refType is a charge nobody can ever refund.
 */
export const BOOSTED_CAMPAIGN_REF_TYPE = "BOOSTED_CAMPAIGN";

/**
 * ⛳⛳ THE IDEMPOTENCY KEY. ONE CHARGE PER (CAMPAIGN, BILLING PERIOD). EVER.
 *
 * This is the single most load-bearing function in the boosted-campaign billing
 * unit, because the thing it prevents is THEFT: a monthly charge that runs twice
 * takes 30 credits — $30 — that the customer never agreed to, and credits ROLL
 * OVER (2026-07-31), so there is no end-of-cycle sweep left to wash it away.
 *
 * ═══ THE GUARD IS STRUCTURAL, NOT A CONVENTION ═════════════════════════════
 * `CreditLedgerEntry.idempotencyKey` is UNIQUE, and `debitCreditsInTx` consults
 * it BEFORE the kill switch, before the frozen check and before the balance
 * check (lib/credits/debit.ts) — so a replay of an already-charged key is acked
 * with `duplicate: true` and writes NOTHING, even if the balance has since gone
 * to zero. That is the same shape `grantCycleCreditsInTx` gets from
 * `CreditCycleEvent`'s UNIQUE (account, cycleKey, kind), which is why the KEY
 * here is built from a `cycleKey` from the same derivation
 * (lib/credits/billing-cycle.ts) rather than from wall-clock "now".
 *
 * ⚠️ IT IS NOT KEYED ON `CreditCycleEvent`, AND IT CANNOT BE. That table's
 * unique triple is (account, cycleKey, kind) — at most ONE row per account per
 * period per kind. A creator can hold SEVEN chargeable boosted campaigns in one
 * period, which is seven separate charges under one account and one cycleKey.
 * The ledger's per-entry unique key is the only guard in the schema with the
 * right cardinality.
 *
 * ═══ THREE CONSEQUENCES, ALL DELIBERATE ═══════════════════════════════════
 *   1. A SECOND TICK IN THE SAME PERIOD WRITES NOTHING. The driver runs DAILY
 *      (like the grant cron, for the same self-healing reason), so ~29 of every
 *      30 runs re-derive keys that are already charged and ack them.
 *   2. RE-BOOSTING INSIDE A PERIOD YOU ALREADY PAID FOR IS FREE. Boost → unboost
 *      → re-boost on the same campaign in one period re-derives the same key and
 *      charges once. That is the honest reading: the period was bought.
 *   3. THE KEY DOES NOT NAME THE PRICE. Unlike the activation top-up's key
 *      (`credit-plan-topup:<account>:<cycle>:<allotment>`, which deliberately
 *      names its target so a re-run at a HIGHER allotment tops up again), a
 *      boosted campaign is one flat price per period. Putting the price in the
 *      key would mean a future price change re-charged every already-paid
 *      campaign in the current period at the new number — and the price HAS
 *      since changed (50 → 30, owner 2026-08-26), so this is no longer
 *      hypothetical.
 */
export function boostedCampaignChargeKey(
  campaignId: string,
  cycleKey: string,
): string {
  return `boosted-campaign:${campaignId}:${cycleKey}`;
}

/**
 * ⚠️ UN-BOOSTING DOES NOT REFUND THE CURRENT PERIOD. WRITTEN DOWN SO IT IS A
 * DECISION AND NOT AN OMISSION.
 *
 * The rule, in full: turning boosting OFF stops every FUTURE charge immediately
 * and refunds NOTHING for the period already paid for. The campaign is served on
 * the partner rail until the period ends, exactly as if it had been left on.
 *
 * WHY, and the reason is not "refunds are hard": the OWNER'S cost is already
 * spent. The partner bills $25 for the MONTH the campaign existed, not for the
 * days it was switched on, so a pro-rata refund would hand back revenue against
 * a cost that cannot be recovered — and would make a boost-then-immediately-
 * unboost loop a way to run partner campaigns for nearly free.
 * `lib/credits/refund.ts` exists and works; this is a policy decision not to
 * call it, and an operator who wants to make an exception has that capability.
 */
export const BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST = false;

/**
 * One live boosted campaign, as the roster arithmetic needs to see it. A
 * structural type rather than a Prisma model so the split below is testable
 * without a database.
 */
export interface BoostedCampaignRow {
  readonly id: string;
  readonly name?: string | null;
  /** When boosting was turned ON. Null only for rows written before the column
   *  existed — sorted LAST, never first, so a null can never steal a free slot
   *  from a campaign with a real timestamp. */
  readonly boostedAt?: Date | null;
}

/** How the inclusion falls across a creator's live boosted campaigns. */
export interface BoostedCampaignRoster<T extends BoostedCampaignRow> {
  /** Inside the plan's inclusion — free, this period and every period. */
  readonly included: readonly T[];
  /** Beyond the inclusion — {@link BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits
   *  each, every period, per campaign. */
  readonly chargeable: readonly T[];
  readonly entitledCount: number;
  /** Credits the WHOLE roster costs for one period. */
  readonly periodCredits: number;
}

/**
 * ⛳ SPLIT A CREATOR'S LIVE BOOSTED CAMPAIGNS INTO FREE AND CHARGEABLE.
 *
 * PURE, and the single definition of "which ones are free" — the boost route,
 * the monthly driver and the creator-facing preview all call THIS, so the number
 * a creator is quoted before they confirm and the number the driver debits a
 * month later cannot come from two different pieces of arithmetic.
 *
 * Sorts by {@link BOOSTED_CAMPAIGN_ORDER_BY}'s rule in JS as well as taking a
 * pre-sorted list, because a caller that forgot the `orderBy` would otherwise
 * charge whichever rows Postgres happened to return first — a silently
 * different customer's bill on every run.
 */
export function splitBoostedCampaignRoster<T extends BoostedCampaignRow>(
  plan: PrismaPlan,
  campaigns: readonly T[],
  purchasedAddOns = 0,
  /** See `boostedCampaignEntitlement`'s `creditMetered` param. */
  creditMetered = true,
  /**
   * ⛳ 2026-08-14 — campaigns ALREADY CHARGED during their current boost
   * streak (owner: a paid boosted slot "doesnt transfer to another
   * campaign"). Read {@link BOOSTED_CAMPAIGN_ORDER_BY}'s docblock before
   * touching this. A campaign in this set is pulled OUT of the
   * boostedAt-ordered race for the free slots entirely: it is always
   * `chargeable` and it never occupies (or vacates) an `included` slot, so
   * un-boosting some OTHER campaign can never slide it back into "free", and
   * it can never sit on a slot a never-charged campaign is waiting for.
   * Omit it (every pre-2026-08-14 caller does, including every test that
   * predates this parameter) to reproduce the original first-come-first-free
   * ordering over every live campaign exactly — this is purely additive.
   * Derive it with `stickyPaidCampaignIds`
   * (lib/plan/boosted-campaign-billing.ts), never by guessing.
   */
  stickyPaidIds: ReadonlySet<string> = EMPTY_ID_SET,
): BoostedCampaignRoster<T> {
  const entitledCount = boostedCampaignEntitlement(plan, purchasedAddOns, creditMetered);
  const ordered = [...campaigns].sort((a, b) => {
    // A null `boostedAt` sorts LAST. It means "we do not know when this was
    // boosted", and the fail-safe direction for an unknown is the PAID tier:
    // guessing it was first would evict a campaign whose timestamp we DO have.
    const at = a.boostedAt ? a.boostedAt.getTime() : Number.POSITIVE_INFINITY;
    const bt = b.boostedAt ? b.boostedAt.getTime() : Number.POSITIVE_INFINITY;
    if (at !== bt) return at - bt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  // Single pass over boostedAt order: a sticky (already-charged) campaign is
  // skipped straight to `chargeable` without consuming one of the
  // `entitledCount` slots a never-charged campaign is competing for.
  const included: T[] = [];
  const chargeable: T[] = [];
  for (const c of ordered) {
    if (stickyPaidIds.has(c.id)) {
      chargeable.push(c);
    } else if (included.length < entitledCount) {
      included.push(c);
    } else {
      chargeable.push(c);
    }
  }
  return {
    included,
    chargeable,
    entitledCount,
    periodCredits: chargeable.length * BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  };
}

/** Shared empty set so an omitted `stickyPaidIds` allocates nothing new. */
const EMPTY_ID_SET: ReadonlySet<string> = Object.freeze(new Set<string>());

/**
 * ⛳⛳ IS BOOSTED POSTING ON THIS DEAL COVERED BY THE PLAN RIGHT NOW? THE ONE
 * PREDICATE (owner, 2026-10-19, to a creator asking if a lapsed Pro loses the
 * boosted deal: *"naw it'll just be there but u cant post more vids unless u
 * switch it back to normal campaign"*).
 *
 * A boosted UGC deal is never switched to NORMAL behind the creator's back. It
 * stays BOOSTED, and this decides whether NEW Boosted posts may go out on it.
 * Every door asks this one function (through `loadBoostedDealCoverage`,
 * lib/plan/boosted-coverage.ts): the composer and planner routes, the batch
 * plan, Drive auto-import, approvals, and the Swello send gate. The daily
 * charge sweep uses the same split, so "charged" and "covered" cannot disagree.
 *
 * A deal is COVERED when, in roster order (first boosted, first served):
 *   · the plan reaches Boosted posting at all (PRO / MAX; never LITE / FREE,
 *     whatever was paid before), AND
 *   · it is one of the plan's included deals, OR it is a paid deal inside the
 *     plan's ceiling (PRO 3) that has been PAID during its current boost
 *     (`stickyPaidIds`) and whose renewal has not failed (`boostUnpaidAt`).
 *     A full admin (`chargeExempt`) is never charged, so the payment half is
 *     waived for them.
 *
 * ⛳ DECIDED ON THE OWNER'S BEHALF (2026-10-19 repair):
 *   · PAID BEFORE COVERED. A deal that lands in the paid band without a charge
 *     (a MAX → PRO downgrade with 3 deals) is uncovered until the daily sweep
 *     charges it, then covered. Before this, it posted for free until the
 *     sweep ran (or for as long as the sweep was deferred). The sweep still
 *     charges it: that is the 2026-08 billing model (charge on boost and on
 *     every renewal), unchanged here. A creator who does not want to pay for
 *     it switches the deal to normal posting.
 *   · THE PAID DEAL KEEPS ITS SLOT. When there are more paid deals than paid
 *     slots (MAX → PRO with 4+), the deals ALREADY paid during their current
 *     boost take the paid slots first, then the rest in roster order. The old
 *     slice gave the slots to older never-paid deals and stranded the one the
 *     creator had just paid for.
 *   · A LAPSE TO LITE REFUNDS NOTHING (see BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST:
 *     the partner's month is already spent). The charge is idempotent per
 *     (deal, billing period), so a creator who comes back to PRO / MAX in the
 *     same period is not charged again for it: the period they paid for counts.
 *
 * `unpaid` names the uncovered deals whose only problem is payment (the
 * renewal failed, or the first charge has not gone through yet). Their way out
 * is a top-up, not an upgrade, so they get their own sentence
 * ({@link boostedDealUncoveredMessage}).
 *
 * Computed live, never stored as "on/off": when the plan comes back (re-sub,
 * LITE → PRO, credits topped up and charged) the deal is covered again with no
 * action from anyone, because it never left BOOSTED.
 */
export function classifyBoostedDeals<
  T extends BoostedCampaignRow & { readonly boostUnpaidAt?: Date | null },
>(
  plan: PrismaPlan,
  campaigns: readonly T[],
  creditMetered = true,
  stickyPaidIds: ReadonlySet<string> = EMPTY_ID_SET,
  /** A full admin: never charged, so a paid-band deal needs no payment. */
  chargeExempt = false,
): {
  readonly roster: BoostedCampaignRoster<T>;
  /** Paid deals inside the ceiling: the ones the sweep charges. */
  readonly payable: readonly T[];
  /** Paid deals past the ceiling (a MAX → PRO downgrade): never charged, never covered. */
  readonly overCeiling: readonly T[];
  readonly covered: ReadonlySet<string>;
  /** Uncovered ONLY for payment: a top-up (and the next daily charge) restores them. */
  readonly unpaid: ReadonlySet<string>;
} {
  const roster = splitBoostedCampaignRoster(plan, campaigns, 0, creditMetered, stickyPaidIds);
  const ceiling = boostedCampaignCeilingEntitlement(plan, 0, creditMetered);
  // Already-paid deals first (stable sort keeps roster order inside each group).
  const chargeable = [...roster.chargeable].sort(
    (a, b) => Number(stickyPaidIds.has(b.id)) - Number(stickyPaidIds.has(a.id)),
  );
  // `slice(0, Infinity)` keeps every row, which is MAX's unbounded ceiling.
  const payable = chargeable.slice(0, Math.max(0, ceiling - roster.included.length));
  const overCeiling = chargeable.slice(payable.length);
  const covered = new Set<string>();
  const unpaid = new Set<string>();
  if (isExternalHandoffPlan(plan)) {
    for (const c of roster.included) covered.add(c.id);
    for (const c of payable) {
      if (!c.boostUnpaidAt && (chargeExempt || stickyPaidIds.has(c.id))) covered.add(c.id);
      else unpaid.add(c.id);
    }
  }
  return { roster, payable, overCeiling, covered, unpaid };
}

/** Why Boosted posting is paused on a deal: the plan, or an unpaid renewal. */
export type BoostedUncoveredReason = "PLAN" | "UNPAID";

/**
 * ⛳ THE ONE SENTENCE A CREATOR READS WHEN BOOSTED POSTING IS BLOCKED ON A DEAL
 * THEIR PLAN NO LONGER COVERS. Server refusals and the UI share it. It names
 * both ways out from the ruling: switch the deal to normal posting, or upgrade.
 */
export const BOOSTED_DEAL_UNCOVERED_MESSAGE =
  "Your plan no longer includes Boosted posting for this UGC deal. Switch it to normal " +
  "posting to keep posting, or upgrade to use Boosted posting again.";

/**
 * The sentence for a deal the plan DOES include, paused only because its
 * monthly charge has not gone through (a failed renewal, or the first charge
 * after it moved into the paid band). Upgrading is not the way out (and on MAX
 * it is impossible); a top-up is.
 */
export const BOOSTED_DEAL_UNPAID_MESSAGE =
  `Boosted posting on this UGC deal is paused until its monthly charge of ` +
  `${BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits goes through. Top up your credits and it ` +
  `renews on the next daily check, or switch it to normal posting to keep posting.`;

/** The sentence for a reason. A missing reason reads as the plan one. */
export function boostedDealUncoveredMessage(reason?: BoostedUncoveredReason | null): string {
  return reason === "UNPAID" ? BOOSTED_DEAL_UNPAID_MESSAGE : BOOSTED_DEAL_UNCOVERED_MESSAGE;
}

/** The machine code that travels with {@link BOOSTED_DEAL_UNCOVERED_MESSAGE}. */
export const BOOSTED_DEAL_UNCOVERED_CODE = "BOOSTED_DEAL_UNCOVERED";
/** The machine code that travels with {@link BOOSTED_DEAL_UNPAID_MESSAGE}. */
export const BOOSTED_DEAL_UNPAID_CODE = "BOOSTED_DEAL_UNPAID";

/** Where an unpaid deal's top-up happens (the credits page, every pack). */
export const BOOSTED_DEAL_TOP_UP_ACTION = { href: "/credits", label: "Top up credits" } as const;

/**
 * The 403 body every server door answers with. `upgradeRequired` lets
 * `planRefusalAction` render the upgrade button (the plan reason only: an
 * unpaid deal gets `topUpHref` instead); `switchToNormalHref` is the deal
 * page, where the creator's switch to normal posting lives.
 */
export function boostedDealUncoveredBody(campaignId: string, reason?: BoostedUncoveredReason | null) {
  const switchToNormalHref = `/campaigns/${campaignId}`;
  if (reason === "UNPAID") {
    return {
      error: BOOSTED_DEAL_UNPAID_MESSAGE,
      code: BOOSTED_DEAL_UNPAID_CODE,
      campaignId,
      topUpHref: BOOSTED_DEAL_TOP_UP_ACTION.href,
      switchToNormalHref,
    };
  }
  return {
    error: BOOSTED_DEAL_UNCOVERED_MESSAGE,
    code: BOOSTED_DEAL_UNCOVERED_CODE,
    upgradeRequired: true as const,
    campaignId,
    switchToNormalHref,
  };
}

/**
 * What turning boosting ON for ONE MORE campaign costs, right now.
 *
 * PURE arithmetic over a count that has already been taken — the same split
 * rule as {@link splitBoostedCampaignRoster}, expressed for the "one more"
 * question the confirm dialog asks. A NEW boost always lands at the BACK of the
 * queue (see {@link BOOSTED_CAMPAIGN_ORDER_BY}), so it is free iff the campaigns
 * ALREADY boosted have not used the inclusion up — which is why this takes the
 * count EXCLUDING the campaign being boosted.
 */
export interface BoostedCampaignQuote {
  /** May this plan boost at all? False ⇒ every other field is moot. */
  readonly eligible: boolean;
  /** Live boosted campaigns NOT counting the one being quoted. */
  readonly activeCount: number;
  readonly entitledCount: number;
  /** Inclusion slots still free. Never negative. */
  readonly remainingIncluded: number;
  /** Does THIS boost fall inside the inclusion? */
  readonly withinInclusion: boolean;
  /**
   * ⛳ EVERY INCLUDED **AND** PAID SLOT IS GONE — THE ANSWER IS "UPGRADE",
   * NOT "PAY" (owner, 2026-08-31: *"no for pro it's 1 boosted campaign
   * included, with a ceiling of 3"*, and *"Once they meet the three, then
   * obviously make them upgrade to max"*).
   *
   * ⛔ THIS IS THE CEILING, NOT THE INCLUSION. A PRO creator who has used
   * their ONE free deal is not `upgradeRequired` — they are
   * {@link chargeCredits}. Only the 4th trips this. `boostCampaign` REFUSES on
   * it (`PLAN_BOOST_CAP`, or `TRIAL_BOOST_CAP` for a trial-funded account) —
   * never a price and never a top-up. MAX can never reach it.
   */
  readonly upgradeRequired: boolean;
  /**
   * Credits turning this boost on costs NOW.
   *
   * ⛳ 0 INSIDE THE INCLUSION, {@link BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} IN
   * THE PAID BAND ABOVE IT, AND 0 AGAIN PAST THE CEILING — because past the
   * ceiling the boost is REFUSED, not sold, so there is no price to quote.
   * Read it together with {@link upgradeRequired}: `chargeCredits === 0` alone
   * does not mean "free".
   *
   * ⚠️ IT RECURS. The same number is debited every billing period the campaign
   * stays boosted, by the MONTHLY driver (lib/plan/boosted-campaign-billing.ts)
   * over `splitBoostedCampaignRoster` — not just once at boost time.
   */
  readonly chargeCredits: number;
  /** Credits it will cost EVERY period after this one, if left on. Same number. */
  readonly recurringCredits: number;
  /** The ceiling this quote measured against. `Infinity` on MAX/ADMIN. */
  readonly ceilingCount: number;
}

export function quoteCampaignBoost(
  plan: PrismaPlan,
  activeCountExcludingThis: number,
  purchasedAddOns = 0,
  /** See `boostedCampaignEntitlement`'s `creditMetered` param. */
  creditMetered = true,
  /**
   * ⛳ THE **TOTAL** LIVE COUNT, WHICH IS NOT ALWAYS `activeCountExcludingThis`.
   *
   * `activeCountExcludingThis` is the count competing for FREE slots, and
   * `boostCampaign` passes `nonStickyCount(...)` for it — already-charged
   * campaigns are pulled out of that race (see
   * {@link BOOSTED_CAMPAIGN_ORDER_BY}). But a paid campaign still OCCUPIES a
   * ceiling slot, so measuring the ceiling against the non-sticky count would
   * let a PRO creator with 3 live deals (1 free + 2 paid, both sticky) buy a
   * 4th. Defaults to `activeCountExcludingThis` so a caller with no sticky set
   * is unchanged.
   */
  totalActiveExcludingThis = activeCountExcludingThis,
): BoostedCampaignQuote {
  const eligible = isExternalHandoffPlan(plan);
  const entitledCount = boostedCampaignEntitlement(plan, purchasedAddOns, creditMetered);
  const ceilingCount = boostedCampaignCeilingEntitlement(
    plan,
    purchasedAddOns,
    creditMetered,
  );
  const remainingIncluded = Math.max(0, entitledCount - activeCountExcludingThis);
  const withinInclusion = eligible && remainingIncluded > 0;
  // Eligible, past the inclusion AND past the ceiling. The owner's answer to
  // that is Max, not a bill.
  const upgradeRequired = eligible && totalActiveExcludingThis >= ceilingCount;
  // The paid band: past the free slots, still under the ceiling.
  const chargeCredits =
    eligible && !withinInclusion && !upgradeRequired
      ? BOOSTED_CAMPAIGN_CREDITS_PER_MONTH
      : 0;
  return {
    eligible,
    activeCount: activeCountExcludingThis,
    entitledCount,
    ceilingCount,
    remainingIncluded,
    withinInclusion,
    upgradeRequired,
    chargeCredits,
    recurringCredits: chargeCredits,
  };
}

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
  /** See `boostedCampaignEntitlement`'s `creditMetered` param. */
  creditMetered = true,
): BoostedCampaignUsage {
  const entitledCount = boostedCampaignEntitlement(plan, purchasedAddOns, creditMetered);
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
