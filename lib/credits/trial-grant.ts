/**
 * Hyper Credits — THE TRIAL GRANT. Funding the 5 free videos.
 *
 * ═══ WHY ═══════════════════════════════════════════════════════════════════
 * Owner (V2): "for v2 trial it should be the first 5 videos posting for free …
 * 5 videos autowarmup + editing for free … load the credits into their account
 * enough for that". A trialing creator resolves to MAX (lib/credits/effective-
 * plan.ts), and MAX is credit-metered — so without a grant at registration they
 * sit at a ZERO balance and `debitCredits` refuses their FIRST post. The trial
 * would be free in name and paywalled in practice. This is the same day-one hole
 * `activation.ts` closes for a paying subscriber, on the signup path.
 *
 * ═══ THE NUMBER IS DERIVED, NEVER TYPED ════════════════════════════════════
 * `TRIAL_GRANT_CREDITS` is computed from the RATE TABLE (5 premium posts,
 * EACH fanned out to every supported platform, + 5 edits), so repricing
 * either in lib/credits/rates.ts moves the grant with it. A literal here
 * would silently under-fund the trial the day prices change, and the symptom
 * would be a creator paywalled mid-flow on their 4th edit. It moved from 25
 * to 30 on 2026-08-08 (v2, flat `PREMIUM_POST` price), and rate table v3
 * (2026-08-12) repriced `PREMIUM_POST` to 0.5 credits PER PLATFORM TARGET —
 * this module briefly kept passing `TRIAL_FREE_POSTS` (a VIDEO count)
 * straight through as `unitCount`, which priced "5 platforms" (i.e. five
 * SINGLE-platform posts) and silently dropped the grant to 22.5. Fixed the
 * same day: `unitCount` is now `TRIAL_FREE_POSTS * TRIAL_PLATFORM_COUNT`, so
 * the grant is **30** again — 5 posts × 4 platforms × 0.5 = 10, + 5 edits × 4
 * = 20.
 *
 * ⚠️ WHY ALL PLATFORMS, NOT ONE. The owner's trial is "5 videos ... posting to
 * all platforms". A trial that only funded a single-platform fan-out would
 * paywall a creator mid-flow the moment they connected a second account —
 * the exact failure the derivation exists to prevent. `TRIAL_PLATFORM_COUNT`
 * is derived from `REQUIRED_PLATFORM_OPTIONS`
 * (lib/campaign/required-platforms.ts), the canonical list of the four
 * platforms Ripple supports (mirrors the Prisma `Platform` enum), so a fifth
 * platform integration widens the trial grant automatically instead of
 * silently under-funding every trial signed up after it.
 *
 * ⚠️ THE GRANT CAN BE FRACTIONAL, AND THAT IS FINE — IT JUST ISN'T RIGHT NOW.
 * Credits moved from Postgres `Int` to `Decimal` in the rate-table v3 change
 * (lib/credits/rates.ts's header), specifically so a half-credit amount is
 * stored exactly. `grantCycleCreditsInTx` validates this with
 * `isHalfCreditMultiple`, not `Number.isInteger` — see lib/credits/cycle.ts.
 * At today's prices the full-fan-out grant happens to land on a whole number
 * (30) because 4 platforms × 0.5 credits is exactly 2 — but the arithmetic
 * below is unchanged by that coincidence; an odd `TRIAL_PLATFORM_COUNT`
 * would produce a genuinely fractional grant and `isHalfCreditMultiple`
 * would still accept it.
 *
 * ═══ WHY THE TRIAL BUYS **PREMIUM** POSTS AND NOT FREE API ONES ════════════
 * The owner's trial is "5 videos autowarmup + editing for free". AUTOWARMUP is
 * the partner rail — `PREMIUM_POST`, 0.5 credits per platform — not the free
 * API rail, so the grant has to cover it or the trial cannot deliver what it
 * advertises. A
 * trialing creator resolves to MAX and could of course post on the free API rail
 * as well (40–100/day, no credits); this grant funds the WARMED-UP five.
 *
 * ═══ IT IS A CALL, NOT A SECOND GRANT ENGINE ═══════════════════════════════
 * Everything goes through `grantCycleCredits`, so the trial inherits the
 * STRUCTURAL idempotency guard — `CreditCycleEvent` UNIQUE (creditAccountId,
 * cycleKey, GRANT). Registration is retried (a re-POST over an unverified row is
 * a normal, supported flow — app/api/auth/register/route.ts), and credits ROLL
 * OVER, so a double grant would be permanent free money. Both the cycle key and
 * the idempotency key are derived from the user, never from the clock:
 *
 *   cycleKey       = TRIAL_CYCLE_KEY  ("trial" — unique WITH the account id)
 *   idempotencyKey = credit-trial-grant:<userId>
 *
 * ═══ WHY A DISTINCT CYCLE KEY AND NOT THE BILLING PERIOD ═══════════════════
 * Using `billingCycleKey` would put the trial grant in the (account, period,
 * GRANT) slot the nightly cron needs, so the cron's real allotment for that
 * period would come back `duplicate` and the creator would be capped at the
 * trial's credits for their whole first month. "trial" is outside the billing
 * period space entirely, so the two never collide.
 *
 * WORKER BOUNDARY: Prisma + sibling credit modules + the PURE `@/lib/trial-gate`
 * and `@/lib/campaign/required-platforms` (same single exception
 * `effective-plan.ts` takes for `@/lib/trial-gate` — `required-platforms.ts`
 * has zero imports of its own, so it carries nothing across the boundary).
 * Enforced by boundary.test.ts.
 */
import { TRIAL_FREE_EDITS, TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import { REQUIRED_PLATFORM_OPTIONS } from "@/lib/campaign/required-platforms";
import { grantCycleCredits, type GrantCycleCreditsResult } from "./cycle";
import { priceCredits } from "./rates";

/**
 * The cycle key every trial grant is booked under. A constant is enough: the
 * uniqueness constraint is (creditAccountId, cycleKey, kind) and the account is
 * already per-user, so "trial" means "this account's one trial grant".
 */
export const TRIAL_CYCLE_KEY = "trial";

/**
 * How many platforms one trial premium post must be funded for. The trial has
 * to cover a REAL, full-fan-out post — "posting to all platforms" (owner,
 * 2026-08-12) — not a degenerate single-platform one, so this is the ceiling,
 * not an assumption about how many a creator will actually pick.
 *
 * Derived from `REQUIRED_PLATFORM_OPTIONS` (lib/campaign/required-platforms.ts),
 * the canonical list of the four platforms Ripple supports (mirrors the
 * Prisma `Platform` enum) — never a literal `4`. Adding a fifth platform
 * integration widens the trial grant automatically instead of silently
 * under-funding every trial signed up after it, which is exactly the failure
 * mode a hardcoded count would reintroduce.
 */
export const TRIAL_PLATFORM_COUNT = REQUIRED_PLATFORM_OPTIONS.length;

/**
 * Credits loaded at registration: enough to post all {@link TRIAL_FREE_POSTS}
 * trial videos to EVERY supported platform ({@link TRIAL_PLATFORM_COUNT}) AND
 * edit all {@link TRIAL_FREE_EDITS} of them. Derived from the rate table — do
 * not replace with a literal.
 *
 * ⚠️ THE TWO QUANTITIES ARE NAMED SEPARATELY, and the arithmetic follows the
 * rate table (5 posts × 4 platforms × 0.5 = 10, + 5 edits × 4 = 20 = **30** at
 * v3; was 5×2 + 5×4 = 30 at v2 too — v3's per-platform pricing lands back on
 * the same total exactly because 4 platforms × 0.5 equals v2's flat 2). It
 * used to read `priceCredits("EDIT", TRIAL_FREE_POSTS)` — the number was
 * right and the SENTENCE was wrong: it said the edit budget follows the POST
 * budget. It does not. Posting is covered by the owner's partnership and
 * costs nothing; each edit accrues real cash to a human editor. Re-pricing
 * the free-post budget must never silently move the amount of money the
 * owner subsidises, so the subsidised quantity has its own name (see
 * `TRIAL_FREE_EDITS`).
 *
 * ⚠️ A LATER BUG, FIXED: for one day (2026-08-12) this passed
 * `TRIAL_FREE_POSTS` alone as `PREMIUM_POST`'s `unitCount`. Rate table v3
 * prices `PREMIUM_POST` per PLATFORM TARGET, not per video, so that priced
 * "5 platforms" — five SINGLE-platform posts — not five full-fan-out ones,
 * and silently dropped the grant to 22.5. The unit changed meaning
 * (video → platform target) and this call site did not follow it. Multiplying
 * by `TRIAL_PLATFORM_COUNT` is the fix, and it is the reason to derive that
 * count from the platform list rather than type a number here too.
 *
 * ⚠️ AND THIS NUMBER IS NOT THE SUBSIDY CAP. Credits are fungible: 30 credits
 * buys SEVEN edits (28 credits) with 2 left over if the creator never posts,
 * and the balance can exceed 30 anyway because credits roll over. The cap on
 * the EXPENSIVE action is enforced in units of edits by
 * lib/editor/trial-subsidy.ts.
 */
export const TRIAL_GRANT_CREDITS =
  priceCredits("PREMIUM_POST", TRIAL_FREE_POSTS * TRIAL_PLATFORM_COUNT) +
  priceCredits("EDIT", TRIAL_FREE_EDITS);

/**
 * Load a fresh creator's trial credits. Safe to call on every registration and
 * every retry — the second call posts nothing and returns `duplicate: true`.
 *
 * Callers should treat a throw as non-fatal (registration must not fail because
 * a grant did): the account still gets its allotment from the nightly cycle
 * driver, which is exactly how `activation.ts` documents the same trade.
 *
 * `plan: "MAX"` is what registration writes for a trialing creator (and what
 * `resolveEffectivePlan` returns for an active trial regardless of the stored
 * column) — passing it explicitly keeps this module free of a DB read.
 */
export async function grantTrialCredits(
  userId: string,
): Promise<GrantCycleCreditsResult> {
  return grantCycleCredits({
    userId,
    plan: "MAX",
    cycleKey: TRIAL_CYCLE_KEY,
    credits: TRIAL_GRANT_CREDITS,
    idempotencyKey: `credit-trial-grant:${userId}`,
    memo: `trial grant: ${TRIAL_FREE_POSTS} premium posts x ${TRIAL_PLATFORM_COUNT} platforms + ${TRIAL_FREE_EDITS} edits`,
  });
}
