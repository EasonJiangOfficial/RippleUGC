/**
 * Hyper Credits — GRANT AT ACTIVATION. The day-one hole.
 *
 * ═══ THE HOLE ══════════════════════════════════════════════════════════════
 * `grantCycleCredits` had exactly ONE caller: the 03:00 daily cron
 * (lib/credits/cycle-driver.ts, worker/index.ts). Nothing granted when a
 * subscription actually became active. So a creator who paid for PRO at 03:05
 * sat at a ZERO balance for ~24 hours — and credits gate scheduling, so they
 * could not post a single thing on the day they paid. That is a day-one churn
 * event, and it is what this module closes.
 *
 * ═══ IT IS A CALL, NOT A NEW ENGINE ════════════════════════════════════════
 * Everything here delegates to `grantCycleCreditsInTx` and the cycle key the
 * driver already derives (`billingCycleKey`, anniversary-anchored off
 * `User.createdAt`). It deliberately does NOT invent a second grant path:
 *
 *   - the SAME `cycleKey` the cron would compute for this instant, so the cron
 *     and this module are talking about the same period;
 *   - the SAME structural guard — `CreditCycleEvent` UNIQUE
 *     (creditAccountId, cycleKey, GRANT) — so a REPLAYED Stripe webhook, a
 *     redelivery three days later, a `customer.subscription.updated` storm, and
 *     the nightly cron all collapse onto one allotment per (user, period).
 *     ⚠️ This is the single most important property in this file: credits ROLL
 *     OVER (2026-07-31), so there is no end-of-cycle sweep left to wash a
 *     double-grant away. A duplicate allotment is PERMANENT free money.
 *   - the SAME not-credit-metered skip (owner spec Q8): a LITE/FREE/ADMIN plan
 *     gets no account, no entry, no event.
 *
 * ═══ MID-CYCLE UPGRADE: TOP UP TO THE PLAN YOU NOW PAY FOR ════════════════
 * A creator who is PRO (100 granted this cycle) and upgrades to MAX would
 * otherwise get NOTHING until their anniversary — they pay $349 and receive a
 * PRO allotment for up to a month. So when the cycle grant comes back
 * `duplicate`, this tops the cycle up to the CURRENT plan's allotment:
 *
 *     delta = monthlyCreditAllotment(effectivePlan) − CreditCycleEvent.creditsApplied
 *
 * and posts it as a single GRANT when positive.
 *
 * ⚠️ WHY THAT CANNOT BE FARMED, which is the only question that matters here:
 *   - the baseline is `CreditCycleEvent.creditsApplied` — the IMMUTABLE record
 *     of the original cycle grant — never the live balance. Spending the
 *     balance to zero and re-triggering activation therefore computes the same
 *     delta, not a fresh allotment;
 *   - the idempotency key names the TARGET allotment, not the delta:
 *     `credit-plan-topup:<account>:<cycle>:<allotment>`. So "this account has
 *     been topped up to N for this cycle" is a fact, and repeating it — a
 *     webhook replay, a MAX→PRO→MAX flip inside one cycle, a cancel/resubscribe
 *     — re-derives the same key and the ledger acks it as a duplicate;
 *   - a downgrade produces a negative delta and posts nothing. Credits roll
 *     over, so there is deliberately no claw-back.
 *
 * It follows that a cycle can hold at most one base grant plus one top-up per
 * distinct target allotment, and with two metered tiers that is a hard ceiling
 * of MAX's 500 per period. No sequence of Stripe events can exceed it.
 *
 * ═══ BEST-EFFORT AT THE CALL SITE, NOT HERE ═══════════════════════════════
 * This function throws on a genuine failure (it is money). Its CALLERS wrap it,
 * because a credit-grant failure must never fail plan activation — the plan
 * write has already committed, and the nightly cron re-grants the same
 * (user, cycle) idempotently on its next tick. Losing the grant costs a day;
 * losing the activation costs the subscription.
 *
 * WORKER BOUNDARY: Prisma + sibling credit modules only (see boundary.test.ts).
 */
import { prisma } from "@/lib/prisma";
import { billingPeriodStart, formatCycleKey, type BillingAnchorUser } from "./billing-cycle";
import { grantCycleCreditsInTx } from "./cycle";
import { allotmentPlan, CREDIT_EFFECTIVE_PLAN_SELECT } from "./effective-plan";
import { postCreditEntryInTx } from "./ledger";
import { monthlyCreditAllotment } from "./plans";
import { CREDIT_TX_OPTIONS, type PrismaTx } from "./tx";

export interface PlanActivationGrantResult {
  /** Nothing was written — see `reason`. */
  skipped: boolean;
  reason: "USER_NOT_FOUND" | "NOT_CREDIT_METERED" | null;
  /**
   * Credits added by THIS call. 0 on every replay — that is the assertion an
   * idempotency test should make, because it is the only number that
   * distinguishes "already granted" from "granted again".
   */
  creditedNow: number;
  /** Which leg produced `creditedNow`. */
  kind: "CYCLE_GRANT" | "UPGRADE_TOPUP" | "NONE";
  cycleKey: string | null;
  balanceCredits: number;
  creditAccountId: string | null;
}

/**
 * WHICH PERIOD does an at-activation grant pay for?
 *
 * ═══ THE PERIOD YOU ARE STANDING IN OPENED BEFORE YOU PAID ═════════════════
 * `billingCycleKey` is anchored on `User.createdAt` — anniversary billing off
 * the SIGNUP day — because Stripe's `current_period_start` is not persisted
 * anywhere on `User` (billing-cycle.ts's header sets out why, and names
 * `billingAnchorDay` as the ONE swap point if it ever is). So a creator who has
 * been on LITE since 2025 and buys PRO on the 14th, with an anchor day of the
 * 15th, lands inside a period that opened 30 days before a cent changed hands.
 * Granting that period in full and then letting the anniversary cron open the
 * next one ~9 hours later is TWO full allotments for ONE charge — permanent,
 * because credits roll over with no cap and no expiry sweep.
 *
 * So the first grant of a subscription pays for the period that is about to
 * OPEN, not the stub the user did not buy: the credits land IMMEDIATELY (the
 * day-one churn event this module exists to close is untouched), and the cron's
 * next anniversary finds the key already taken and correctly does nothing.
 *
 * ═══ THE THREE CASES, AND WHY EACH IS THE KEY IT IS ════════════════════════
 *   1. the period opened TODAY → no unpaid stub exists, so the containing key
 *      is exactly right. This is the ordinary renewal/anniversary alignment.
 *   2. the containing period ALREADY HAS A GRANT → this is the mid-cycle
 *      upgrade / webhook-replay path and it is CORRECT as written
 *      (`credit-plan-topup:…`, below). Untouched.
 *   3. otherwise → the NEXT period's key.
 *
 * ⚠️ IT MUST STAY A FUNCTION OF (user, now, what is already granted), AND
 * NOTHING ELSE. `activatePro` runs on `customer.subscription.updated` too, which
 * Stripe fires for reasons that are not payments at all, and redelivers for up
 * to 3 days. A rule like "grant the first unclaimed key" would mint a fresh
 * allotment on every one of those. Here, a replay re-derives the SAME key — the
 * containing period stays unclaimed, so case 3 keeps returning the same next
 * key — and the structural (account, cycleKey, GRANT) guard acks it.
 *
 * ponytail: this defers the grant by up to one period-remainder rather than
 * matching Stripe's real period. Persisting `current_period_start` and swapping
 * `billingAnchorDay` to it is the exact upgrade path, and it needs a schema
 * change this unit does not own.
 */
async function activationCycleKey(
  tx: PrismaTx,
  userId: string,
  user: BillingAnchorUser,
  now: Date,
): Promise<string> {
  const containingKey = formatCycleKey(billingPeriodStart(user, now));

  // (1) Both are `YYYY-MM-DD` UTC, so this is a plain day comparison.
  if (containingKey === formatCycleKey(now)) return containingKey;

  // (2) No account ⇒ nothing has ever been granted ⇒ certainly not this period.
  const account = await tx.creditAccount.findUnique({ where: { userId } });
  if (account) {
    const already = await tx.creditCycleEvent.findUnique({
      where: {
        creditAccountId_cycleKey_kind: {
          creditAccountId: account.id,
          cycleKey: containingKey,
          kind: "GRANT",
        },
      },
    });
    if (already) return containingKey;
  }

  // (3) The anchor day is clamped to 1..28 (billing-cycle.ts), so +1 month is
  // exact and cannot spill into a neighbouring month.
  const start = billingPeriodStart(user, now);
  return formatCycleKey(
    new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, start.getUTCDate())),
  );
}

const NOTHING = (reason: PlanActivationGrantResult["reason"]): PlanActivationGrantResult => ({
  skipped: true,
  reason,
  creditedNow: 0,
  kind: "NONE",
  cycleKey: null,
  balanceCredits: 0,
  creditAccountId: null,
});

/**
 * Ensure `userId` holds their CURRENT billing period's allotment for the plan
 * they are on RIGHT NOW. Safe to call on every plan activation, renewal,
 * upgrade and webhook replay.
 *
 * @param now injected by tests; production passes nothing. The instant only
 *   selects WHICH billing period — two calls anywhere inside the same period
 *   resolve to the same `cycleKey` and therefore to the same grant.
 */
export async function grantCreditsOnPlanActivation(
  userId: string,
  now: Date = new Date(),
): Promise<PlanActivationGrantResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { ...CREDIT_EFFECTIVE_PLAN_SELECT, createdAt: true },
  });
  // A missing user is a bug or a race, never a free grant.
  if (!user) return NOTHING("USER_NOT_FOUND");

  // ⚠️ THE ALLOTMENT FOLLOWS THE MONEY, NOT THE ENTITLEMENT. NOT
  // `resolveEffectivePlan`: that returns MAX for any future `trialEndsAt`, which
  // `activatePro` does NOT clear on conversion — so it sized a $149 PRO
  // subscriber's grant at MAX's 190. See `allotmentPlan` (./effective-plan.ts)
  // for the full argument; the cron uses the same function, on purpose.
  const plan = allotmentPlan(user, now);

  return prisma.$transaction(async (tx) => {
    // ⚠️ Derived INSIDE the transaction: it reads what has already been granted.
    const cycleKey = await activationCycleKey(tx, userId, user, now);
    const grant = await grantCycleCreditsInTx(tx, { userId, plan, cycleKey });

    if (grant.skipped) return NOTHING("NOT_CREDIT_METERED");

    if (!grant.duplicate) {
      return {
        skipped: false,
        reason: null,
        creditedNow: grant.grantedCredits,
        kind: "CYCLE_GRANT" as const,
        cycleKey,
        balanceCredits: grant.balanceCredits,
        creditAccountId: grant.creditAccountId,
      };
    }

    // ── ALREADY GRANTED THIS PERIOD ────────────────────────────────────────
    // Non-null: grantCycleCreditsInTx only reaches `duplicate` for a metered
    // plan, and every metered plan has an allotment.
    const allotment = monthlyCreditAllotment(plan)!;
    const delta = allotment - grant.grantedCredits;
    if (delta <= 0) {
      // The common case by far: the nightly cron already granted this period,
      // or this is a plain webhook replay. Nothing owed.
      return {
        skipped: false,
        reason: null,
        creditedNow: 0,
        kind: "NONE" as const,
        cycleKey,
        balanceCredits: grant.balanceCredits,
        creditAccountId: grant.creditAccountId,
      };
    }

    const posted = await postCreditEntryInTx(tx, {
      creditAccountId: grant.creditAccountId,
      type: "GRANT",
      amountCredits: delta,
      cycleKey,
      refType: "PLAN_UPGRADE",
      refId: plan,
      // Names the TARGET, not the delta — see the header's farming argument.
      idempotencyKey: `credit-plan-topup:${grant.creditAccountId}:${cycleKey}:${allotment}`,
      memo:
        `mid-cycle upgrade to ${plan}: topped ${cycleKey} up from ` +
        `${grant.grantedCredits} to ${allotment} credits`,
    });

    return {
      skipped: false,
      reason: null,
      creditedNow: posted.duplicate ? 0 : delta,
      kind: (posted.duplicate ? "NONE" : "UPGRADE_TOPUP") as "NONE" | "UPGRADE_TOPUP",
      cycleKey,
      balanceCredits: posted.account.balanceCredits.toNumber(),
      creditAccountId: grant.creditAccountId,
    };
  }, CREDIT_TX_OPTIONS);
}
