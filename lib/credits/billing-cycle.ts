/**
 * Hyper Credits — WHICH CYCLE IS THIS? The `cycleKey` derivation.
 *
 * `lib/credits/cycle.ts` treats `cycleKey` as opaque and says so at length
 * (cycle.ts:30-34): the CALLER owns cycle naming, and must derive it from the
 * BILLING PERIOD rather than from wall-clock "now". This file is that caller's
 * half of the contract, factored out so there is exactly one derivation in the
 * repo and it is directly testable.
 *
 * ═══ WHY `new Date()` IS THE BUG, NOT THE SHORTCUT ═════════════════════════
 * The obvious implementation is `` `${y}-${mm}` `` off the current clock. It is
 * wrong in two independent ways, and both failures are SILENT:
 *
 *   1. MIS-BUCKETING. A creator whose billing anchor is the 15th spends the
 *      period 2026-07-15 → 2026-08-15 on ONE allotment. A wall-clock key calls
 *      the first half "2026-07" and the second half "2026-08" — so on 2026-08-01
 *      the cron mints a SECOND grant for a period that has not ended. The user
 *      silently gets double credits every month, and nothing in the engine can
 *      notice: `CreditCycleEvent`'s unique triple is (account, cycleKey, kind),
 *      and the two keys genuinely differ.
 *   2. LATE / RE-RUN GRANTS. A cron that fires late, or is re-run by hand the
 *      next day, must still NAME THE PERIOD IT IS GRANTING. Deriving the key
 *      from the clock inside a late run mints an allotment under a key nobody
 *      has seen before, and the structural guard does not fire.
 *
 * ⚠️ BOTH FAILURES GOT STRICTLY WORSE ON 2026-07-31, when credits became
 * ROLL-OVER (reversing spec Q2). There is no longer an end-of-cycle sweep to
 * wash an accidental extra allotment away: an over-grant is now PERMANENT, and
 * compounds every month it recurs.
 *
 * Both are invisible until someone reconciles the ledger months later, which is
 * why the driver's suite asserts the KEY and asserts a second run at a later
 * wall-clock date inside the SAME period is a DUPLICATE.
 *
 * ═══ WHERE THE ANCHOR COMES FROM, AND WHY IT IS `createdAt` ════════════════
 * Ripple does NOT persist Stripe's `current_period_start` / `current_period_end`
 * for the PLAN subscription. Verified, not assumed:
 *
 *   - the only `currentPeriodEnd` column in the schema belongs to
 *     `WarmupEntitlement` — the VA-warmup ADD-ON, a separate Stripe
 *     subscription on the same customer. It is not the plan's period.
 *   - `User` carries `stripeSubscriptionId`, `stripePriceId`, `planExpiresAt`
 *     (written only from `cancel_at`, so null for every non-cancelling
 *     subscriber) and `trialEndsAt`. None of them is a period start.
 *
 * `trialEndsAt` looks like the natural anchor — a trial converts to paid on that
 * date, which IS Stripe's billing anchor for the standard signup→subscribe path.
 * It is still NOT usable, but ⚠️ 2026-08-13 — **NOT FOR THE REASON THIS
 * PARAGRAPH USED TO GIVE, WHICH WAS FALSE AND MASKED A LIVE MONEY BUG.** It
 * claimed `app/api/stripe/webhook/route.ts:347` nulls `trialEndsAt` "the moment
 * the subscription activates". It does not, and never did: the ONLY
 * `trialEndsAt: null` write in that file is in `deactivatePro` (route.ts:384),
 * on CANCELLATION. `activatePro` writes `plan`, `stripeSubscriptionId` and
 * `trialDecisionMade` and LEAVES `trialEndsAt` ALONE.
 *
 * That mistake cost real money elsewhere. Anyone reading this file believed a
 * converted subscriber could not carry a future `trialEndsAt` — so
 * `resolveEffectivePlan`'s "any active trial ⇒ MAX" rule looked unreachable on
 * the paid path, and BOTH grant sites sized a $149 PRO subscriber's allotment at
 * MAX's 190. The fix is `allotmentPlan` (./effective-plan.ts); this correction
 * is here so the next reader is not talked out of the bug a second time.
 *
 * The REAL reason `trialEndsAt` is not the anchor: it is null for every user who
 * never had a trial (operator- and team-provisioned accounts, legacy rows), and
 * a nullable anchor cannot name a period for them at all.
 *
 * So the anchor is `User.createdAt`: ANNIVERSARY BILLING off the signup day.
 * It is the only per-user date on the row that is immutable (no write path in
 * `app/`, `lib/` or `worker/` ever sets it), always present, and independent of
 * plan state. Immutability is not a nicety here — it is what makes the
 * structural idempotency guard bind. A key derived from a MUTABLE field can be
 * re-derived differently for the same real period, and `CreditCycleEvent`'s
 * unique triple cannot tell that apart from a genuinely new cycle.
 *
 * ⚠️ IF A REAL PERIOD START IS EVER PERSISTED (a schema unit's call, not this
 * one's), change `billingAnchorDay` and NOTHING ELSE. Every test in
 * `__tests__/billing-cycle.test.ts` is written against these three exported
 * functions rather than against `createdAt`, so the swap is a one-function
 * change with the suite still meaningful.
 *
 * ═══ THE KEY FORMAT ════════════════════════════════════════════════════════
 * `YYYY-MM-DD` — the UTC date the period STARTED, e.g. "2026-07-15". Not
 * "2026-07": a month key cannot name a period that straddles two months, which
 * is the entire failure above. It sorts chronologically as a string, and it is
 * self-describing in an operator's ledger dump.
 *
 * WORKER BOUNDARY: zero imports. Pure date arithmetic.
 */

/**
 * The latest day-of-month usable as a billing anchor.
 *
 * 28, because February has 28 days in every year. A user created on the 31st
 * anchors to the 28th rather than to "the last day of the month": a FIXED day
 * makes `Date.UTC(y, m - 1, day)` exact with no month-length special-casing, and
 * makes the previous period start exactly one calendar month earlier. A
 * last-day-of-month rule would make Jan 31 → Feb 28 → Mar 28 (drifting) or
 * require its own month-length table, for a cohort of users whose real Stripe
 * anchor we do not have anyway.
 *
 * `lib/capacity/collectors.ts`'s `billingPeriodStartUtc` already uses the same
 * 1..28 convention for the Resend meter, so this is the repo's existing rule.
 */
export const MAX_BILLING_ANCHOR_DAY = 28;

/**
 * The fields the derivation reads. A structural type, not a Prisma model, so a
 * test can construct one and the driver's `select` stays minimal.
 */
export interface BillingAnchorUser {
  /** IMMUTABLE. See the header for why this — and not `trialEndsAt` — is it. */
  createdAt: Date;
}

/**
 * The day of the month this user's billing period turns over, in 1..28.
 *
 * ⚠️ THE SINGLE SWAP POINT. Everything else in this file is arithmetic over
 * whatever this returns.
 */
export function billingAnchorDay(user: BillingAnchorUser): number {
  const day = user.createdAt.getUTCDate();
  return Math.min(Math.max(day, 1), MAX_BILLING_ANCHOR_DAY);
}

/**
 * Start of the billing period CONTAINING `now` (UTC).
 *
 * On or after the anchor day → this month's anchor; before it → LAST month's.
 * `Date.UTC` normalises the year rollover, so December → January needs no
 * special case, and the 1..28 clamp guarantees `Date.UTC(y, m - 1, day)` cannot
 * spill into a neighbouring month.
 */
export function billingPeriodStart(user: BillingAnchorUser, now: Date): Date {
  const day = billingAnchorDay(user);
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return now.getUTCDate() >= day
    ? new Date(Date.UTC(y, m, day))
    : new Date(Date.UTC(y, m - 1, day));
}

/** Start of the period immediately BEFORE the one containing `now` — i.e. the
 *  period a cycle-boundary run is CLOSING. */
export function previousBillingPeriodStart(user: BillingAnchorUser, now: Date): Date {
  const start = billingPeriodStart(user, now);
  return new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - 1, start.getUTCDate()),
  );
}

/** `YYYY-MM-DD` (UTC) — see the header on why the key is a DATE, not a month. */
export function formatCycleKey(periodStart: Date): string {
  return periodStart.toISOString().slice(0, 10);
}

/**
 * THE cycle this user is currently spending in. Pass to `grantCycleCredits`.
 *
 * Depends on `now` ONLY through "which period contains it" — two calls anywhere
 * inside the same billing period return the same string, which is what makes a
 * late or repeated cron run a structural no-op instead of a second grant.
 */
export function billingCycleKey(user: BillingAnchorUser, now: Date): string {
  return formatCycleKey(billingPeriodStart(user, now));
}

/**
 * The period immediately before the one containing `now`.
 *
 * ⚠️ 2026-07-31 — THIS NO LONGER HAS A PRODUCTION CALLER, and its old docstring
 * ("the cycle a boundary run is CLOSING; pass to `expireCycleCredits`") is now
 * WRONG. Credits ROLL OVER (reverses spec Q2), so a boundary run closes nothing
 * and `runCreditCycle` never expires. Kept because it is pure, tested date
 * arithmetic that reporting and operator scripts legitimately want ("what did
 * last period look like").
 *
 * ⚠️ IF YOU ARE ABOUT TO PASS THIS TO `expireCycleCredits` ON A SCHEDULE, STOP —
 * that is re-introducing cycle expiry. It was ALSO the wrong key even back when
 * expiry was policy: a computed "previous" key names periods the user never had,
 * which zeroed every balance on the second tick (lib/credits/cycle-driver.ts's
 * history).
 */
export function previousBillingCycleKey(user: BillingAnchorUser, now: Date): string {
  return formatCycleKey(previousBillingPeriodStart(user, now));
}

/**
 * The period immediately AFTER the one containing `now` — the one ABOUT TO OPEN.
 *
 * ⚠️ THIS IS A GRANT KEY, AND ITS ONE CALLER IS THE V2-CUTOVER RULE. A user who
 * has NEVER been granted anything is standing in a period that opened before
 * they had credits at all: `lib/credits/cycle-driver.ts` pays them for the
 * period about to open instead, so the cutover allotment and their next billing
 * turnover are the SAME event rather than two. `activation.ts` reaches the same
 * key by the same arithmetic for the same reason (a creator who buys mid-period
 * did not pay for the stub they are standing in); it derives it inline because
 * it needs the `Date`, not the string, and this module owns no transaction.
 *
 * The anchor day is clamped to 1..28 (`MAX_BILLING_ANCHOR_DAY`), so `+1 month`
 * is exact and cannot spill into a neighbouring month.
 */
export function nextBillingCycleKey(user: BillingAnchorUser, now: Date): string {
  const start = billingPeriodStart(user, now);
  return formatCycleKey(
    new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, start.getUTCDate())),
  );
}
