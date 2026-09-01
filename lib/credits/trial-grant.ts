/**
 * ═══ WHAT THE 7-DAY MAX TRIAL IS WORTH, IN CREDITS ═════════════════════════
 *
 * Owner ruling, 2026-08-31, verbatim:
 *
 *   "combine the current trial, the 7-day thing on production, with the v2
 *    version. It should still be a 7-day free trial and it should be a 7-day
 *    free trial with the Max plan. Give them enough credits to have 5 videos
 *    edited for them and posted."
 *
 *   "For the boosted campaign, have one included with their trial that they can
 *    create. It should still be 7 days but only give them enough credits to
 *    have 5 videos edited and posted across 3 platforms each for the boosted
 *    posting"
 *
 * ═══ ⚠️ ONE GRANT, NOT TWO ════════════════════════════════════════════════
 * The two sentences are the SAME allowance stated twice, the second one
 * narrowing the first. "5 videos edited for them and posted" is the shape; "5
 * videos edited and posted across 3 platforms each" is that shape with the
 * platform count filled in. Reading them as two grants would fund ten videos,
 * which neither sentence asks for. So there is exactly one number below and it
 * is built from the SECOND, more specific sentence — the smaller reading.
 *
 * ═══ ⛔ DERIVED FROM THE RATE TABLE. NEVER A LITERAL. ══════════════════════
 * `lib/credits/rates.ts` is VERSIONED and prices are resolved from it
 * server-side. A hard-coded `27.5` here would silently become wrong the moment
 * a v4 table is appended — the exact class of staleness that table's own
 * docblock exists to prevent. So the figure is computed by `priceCredits` at
 * module load, from {@link CREDIT_RATE_VERSION}, and moves with the table by
 * construction.
 *
 * ═══ THE ARITHMETIC, WRITTEN OUT ══════════════════════════════════════════
 * At rate table v3 (`EDIT` 4, `PREMIUM_POST` 0.5 per platform):
 *
 *     5 edits              5 x EDIT(4)                     = 20
 *   + 5 videos x 3 plats   15 x PREMIUM_POST(0.5)          =  7.5
 *   ─────────────────────────────────────────────────────────────
 *     TRIAL_CREDIT_GRANT                                   = 27.5
 *
 * ═══ ⚠️ WHY `BOOSTED_CAMPAIGN` (30) IS NOT IN THAT SUM ════════════════════
 * The owner said the boosted campaign is *"included with their trial"* — an
 * ENTITLEMENT, not something the trial's credits have to buy. `BOOSTED_CAMPAIGN`
 * (lib/credits/rates.ts) prices only an EXTRA boosted campaign beyond the count
 * a plan already includes, and the trial runs on MAX, which includes three. So
 * the one campaign the ruling promises costs zero credits, and adding 30 here
 * would fund a SECOND campaign the owner did not ask for — it would also more
 * than double the grant, making the trial's cost to Ripple dominated by a line
 * item that is supposed to be free.
 *
 * ⚠️ IF MAX'S INCLUDED BOOSTED COUNT EVER DROPS TO ZERO, this reasoning breaks
 * and the campaign becomes a real charge. `lib/plan/boosted-campaigns.ts` owns
 * that count; {@link TRIAL_INCLUDED_BOOSTED_CAMPAIGNS} records what the trial
 * was promised so the two can be compared instead of assumed.
 *
 * ═══ WHY THE POSTS ARE PRICED ON THE BOOSTED/PREMIUM RAIL ═════════════════
 * Normal API posting is FREE on every plan and has no price in the rate table
 * at all (see its "TWO FULFILMENT RAILS" section). The owner priced the trial
 * against *"the boosted posting"*, which bills `PREMIUM_POST` per platform
 * target — `SCHEDULED_POST_BILLABLE_ACTION` in lib/scheduling/hooks.ts. That is
 * why the multiplier is platforms and not videos.
 *
 * PURE: no Prisma, no next/*, so the Railway worker can import it.
 */
import { CREDIT_RATE_VERSION, priceCredits } from "./rates";

/** Videos the trial pays a human editor for. Owner, 2026-08-31: "5 videos edited". */
export const TRIAL_GRANT_EDITS = 5;

/** Videos the trial posts. The SAME five — see "ONE GRANT, NOT TWO" above. */
export const TRIAL_GRANT_VIDEOS = 5;

/** Platforms each of those videos goes out to. Owner: "across 3 platforms each". */
export const TRIAL_GRANT_PLATFORMS_PER_VIDEO = 3;

/**
 * Boosted campaigns the trial includes. Owner: *"have one included with their
 * trial that they can create"*. An ENTITLEMENT, not a credit cost — see the
 * header for why it contributes nothing to {@link TRIAL_CREDIT_GRANT}.
 */
export const TRIAL_INCLUDED_BOOSTED_CAMPAIGNS = 1;

/** Total boosted platform-posts the grant funds: 5 videos x 3 platforms. */
export const TRIAL_GRANT_PLATFORM_POSTS =
  TRIAL_GRANT_VIDEOS * TRIAL_GRANT_PLATFORMS_PER_VIDEO;

/**
 * The credits a fresh 7-day MAX trial is funded with.
 *
 * DERIVED, never written down. At v3 this evaluates to **27.5**. Priced at the
 * CURRENT rate version on purpose: a trial granted today is spent today, so it
 * must be funded at today's prices, not at the version some historical ledger
 * row was charged under.
 */
export const TRIAL_CREDIT_GRANT =
  priceCredits("EDIT", TRIAL_GRANT_EDITS, CREDIT_RATE_VERSION) +
  priceCredits("PREMIUM_POST", TRIAL_GRANT_PLATFORM_POSTS, CREDIT_RATE_VERSION);
