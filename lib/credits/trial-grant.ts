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
 * ═══ ⚠️ SUPERSEDED ON THE PLATFORM COUNT — owner, 2026-09-06, verbatim ═════
 *
 *   "trial is 7 days and 5 posts worth of credits"
 *   "5 boosted posts across 4 platforms"
 *   "they should get that amount of credits"
 *
 * FOUR platforms, not three. The 08-31 ruling above still owns everything else
 * — 7 days, MAX, 5 videos, one included boosted campaign, the boosted rail as
 * the price basis — and it is kept verbatim because the 09-06 correction only
 * changes {@link TRIAL_GRANT_PLATFORMS_PER_VIDEO}. Every other figure here is
 * derived and moved on its own.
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
 * server-side. A hard-coded `30` here would silently become wrong the moment
 * a v4 table is appended — the exact class of staleness that table's own
 * docblock exists to prevent. So the figure is computed by `priceCredits` at
 * module load, from {@link CREDIT_RATE_VERSION}, and moves with the table by
 * construction.
 *
 * ═══ THE ARITHMETIC, WRITTEN OUT ══════════════════════════════════════════
 * At rate table v3 (`EDIT` 4, `PREMIUM_POST` 0.5 per platform):
 *
 *     5 edits              5 x EDIT(4)                     = 20
 *   + 5 videos x 4 plats   20 x PREMIUM_POST(0.5)          = 10
 *   ─────────────────────────────────────────────────────────────
 *     TRIAL_CREDIT_GRANT                                   = 30
 *
 * ═══ ⚠️ WHY `BOOSTED_CAMPAIGN` (30/campaign) IS NOT IN THAT SUM ═══════════
 * (It prices at 30 and the grant now also totals 30. Coincidence, not a link —
 * one is a rate-table row, the other a sum of two other rows.)
 * The owner said the boosted campaign is *"included with their trial"* — an
 * ENTITLEMENT, not something the trial's credits have to buy. `BOOSTED_CAMPAIGN`
 * (lib/credits/rates.ts) prices only an EXTRA boosted campaign beyond the count
 * a plan already includes, and the trial runs on MAX, which includes three. So
 * the one campaign the ruling promises costs zero credits, and adding 30 here
 * would fund a SECOND campaign the owner did not ask for — it would also
 * DOUBLE the grant, making the trial's cost to Ripple dominated by a line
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

/**
 * Platforms each of those videos goes out to.
 * Owner, 2026-09-06: *"5 boosted posts across 4 platforms"* — superseding the
 * 2026-08-31 *"across 3 platforms each"*. This is the ONLY line the correction
 * changes; {@link TRIAL_GRANT_PLATFORM_POSTS} and {@link TRIAL_CREDIT_GRANT}
 * follow from it.
 */
export const TRIAL_GRANT_PLATFORMS_PER_VIDEO = 4;

/**
 * Boosted campaigns the trial includes. Owner: *"have one included with their
 * trial that they can create"*. An ENTITLEMENT, not a credit cost — see the
 * header for why it contributes nothing to {@link TRIAL_CREDIT_GRANT}.
 */
export const TRIAL_INCLUDED_BOOSTED_CAMPAIGNS = 1;

/** Total boosted platform-posts the grant funds: 5 videos x 4 platforms. */
export const TRIAL_GRANT_PLATFORM_POSTS =
  TRIAL_GRANT_VIDEOS * TRIAL_GRANT_PLATFORMS_PER_VIDEO;

/**
 * The credits a fresh 7-day MAX trial is funded with.
 *
 * DERIVED, never written down. At v3 this evaluates to **30**. Priced at the
 * CURRENT rate version on purpose: a trial granted today is spent today, so it
 * must be funded at today's prices, not at the version some historical ledger
 * row was charged under.
 */
export const TRIAL_CREDIT_GRANT =
  priceCredits("EDIT", TRIAL_GRANT_EDITS, CREDIT_RATE_VERSION) +
  priceCredits("PREMIUM_POST", TRIAL_GRANT_PLATFORM_POSTS, CREDIT_RATE_VERSION);
