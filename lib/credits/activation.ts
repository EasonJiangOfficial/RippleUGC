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
import { billingCycleKey } from "./billing-cycle";
import { grantCycleCreditsInTx } from "./cycle";
import { CREDIT_EFFECTIVE_PLAN_SELECT, resolveEffectivePlan } from "./effective-plan";
import { postCreditEntryInTx } from "./ledger";
import { monthlyCreditAllotment } from "./plans";
import { CREDIT_TX_OPTIONS } from "./tx";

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

  // The EFFECTIVE plan, exactly as the cron resolves it — a stored column can
  // say MAX for a lapsed trial that the product treats as FREE.
  const plan = resolveEffectivePlan(user, now);
  const cycleKey = billingCycleKey(user, now);

  return prisma.$transaction(async (tx) => {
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
