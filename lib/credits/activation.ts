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
 *     over, so there is deliberately no claw-back. THAT IS THE DECISION, not an
 *     oversight: a claw-back can push a PAID account's balance negative (the
 *     creator may already have spent the MAX allotment before stepping down to
 *     PRO), and the next renewal already sizes itself to the new plan. Owner,
 *     2026-09-03, asked only that an UPGRADE compute the difference.
 *
 * ═══ TRIAL → PAID IS NOT AN UPGRADE, AND ITS "OLD ALLOWANCE" IS ZERO ═══════
 * A converting trialist gets the FULL allotment of the plan they just bought —
 * the 30-credit trial grant is NOT subtracted. Two independent reasons, both
 * structural rather than generous:
 *
 *   - the trial grant is not a cycle grant at all. It carries `refType: "TRIAL"`
 *     and NO `cycleKey` (see `grantTrialCredits` below), so it never creates the
 *     `CreditCycleEvent` this delta is measured against. `grant.grantedCredits`
 *     for a converting trialist is therefore 0, and the FIRST leg above — the
 *     ordinary cycle grant — is what fires, not the top-up leg;
 *   - it is a different currency of promise. TRIAL_CREDIT_GRANT funds a 7-day
 *     window (`isTrialOver`, lib/trial-gate.ts); the monthly allotment funds a
 *     BILLING PERIOD the creator has now paid for. Netting the trial off the
 *     first paid month would charge a subscriber for credits they were given
 *     before they were a subscriber.
 *
 * The size of that first paid grant still follows the MONEY, not the trial
 * entitlement — `allotmentPlan` (./effective-plan.ts) reads the paid column, so
 * a $149 PRO subscriber whose trial window is still open gets PRO's allotment
 * and not MAX's. That is a separate defect with its own suite
 * (__tests__/u06-credit-allotment.test.ts).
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
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getOrCreateCreditAccountInTx } from "./account";
import { billingPeriodStart, formatCycleKey, type BillingAnchorUser } from "./billing-cycle";
import { grantCycleCreditsInTx } from "./cycle";
import { allotmentPlan, CREDIT_EFFECTIVE_PLAN_SELECT } from "./effective-plan";
import { postCreditEntryInTx } from "./ledger";
import { monthlyCreditAllotment } from "./plans";
import {
  TRIAL_CREDIT_GRANT,
  TRIAL_GRANT_EDITS,
  TRIAL_GRANT_PLATFORM_POSTS,
} from "./trial-grant";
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
export async function activationCycleKey(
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
  // ⚠️ THE ALLOTMENT FOLLOWS THE MONEY, NOT THE ENTITLEMENT. NOT
  // `resolveEffectivePlan`: that returns MAX for any future `trialEndsAt`, which
  // `activatePro` does NOT clear on conversion — so it sized a $149 PRO
  // subscriber's grant at MAX's 190. See `allotmentPlan` (./effective-plan.ts)
  // for the full argument; the cron uses the same function, on purpose.
  return prisma.$transaction(async (tx) => {
    // Plan writers take the User row lock first, then the CreditAccount lock.
    // Read the plan after that lock so a queued grant cannot mint the old tier
    // after a Lite reset committed.
    // NO KEY UPDATE still serializes plan writers, while allowing the FK KEY
    // SHARE lock needed by a concurrent first CreditAccount insert.
    await tx.$executeRaw(Prisma.sql`SELECT id FROM "User" WHERE id = ${userId} FOR NO KEY UPDATE`);
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { ...CREDIT_EFFECTIVE_PLAN_SELECT, adminRole: true, createdAt: true },
    });
    if (!user) return NOTHING("USER_NOT_FOUND");
    const plan = allotmentPlan(user, now);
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

/**
 * ═══ THE TRIAL GRANT — ONE 30-CREDIT GRANT, ONCE PER ACCOUNT, EVER ═══════
 *
 * Owner ruling, 2026-08-31, verbatim: *"trial is run out of time"* / *"but
 * still issue credits"*. So the trial ENDS on the seven-day clock and only the
 * clock (`isTrialOver`, lib/trial-gate.ts), and the credits inside that window
 * are REAL currency: granted here, spent by `debitCreditsInTx`, shown by
 * /api/credits/balance. Running out of credits ends nothing — it only means no
 * more PAID actions (editing, boosted posting) until the clock runs out or the
 * creator subscribes. Normal API posting is free on every plan and is never
 * touched by a balance.
 *
 * This reverses the 2026-08-13 ruling (*"honestly just dont even do credits
 * for the trial"*) that deleted the old `grantTrialCredits`.
 *
 * ═══ ⛔ IT IS NOT A CYCLE GRANT, AND MUST NEVER BECOME ONE ═════════════════
 * No `cycleKey`, no `CreditCycleEvent`. A cycle grant means "this account is
 * entitled to its plan's monthly allotment for this period", and a trialing
 * account is entitled to no such thing — a trialing creator resolves to MAX
 * (`resolveEffectivePlan`), and MAX's allotment is a paid subscriber's, not a
 * trial's. `rollUserCycle` (./cycle-driver.ts) still returns early on
 * `isTrialFunded` for exactly that reason, and that early return is LOAD-
 * BEARING: without it the nightly cron would top a trialing signup up to MAX's
 * full monthly allotment, credits roll over, and nothing sweeps them.
 *
 * So the trial's funding is ONE flat entry: `refType: "TRIAL"`, no cycle.
 *
 * ═══ IDEMPOTENT ON THE ACCOUNT, FOR THE ACCOUNT'S WHOLE LIFETIME ══════════
 * The key is `credit-trial-grant:<creditAccountId>` — no date, no window, no
 * trial-instance id. Starting a trial TWICE therefore grants ONCE. That is
 * deliberate and it is the strict reading of "idempotent": a second trial is
 * reachable through the operator paths (`app/api/admin/route.ts`'s trialDays
 * control, `restoreTrialAndClearFingerprints`), and a per-window key would let
 * an operator mint 30 credits per toggle. An operator who genuinely means to
 * re-fund an account has `adjustCredits` (./adjust.ts), which is audited.
 *
 * ═══ CALLERS ══════════════════════════════════════════════════════════════
 * Legacy/operator paths that start or restore a native trial:
 *   · app/api/admin/route.ts             — the operator trialDays control
 *   · lib/connected-account/trial-restore.ts — admin false-positive restore
 *   · scripts/migrate-pre-v2-users-to-trial.ts — the V1 migration
 * Signup now only enrolls an offer. The Decide acceptance route writes its
 * rollout grant with postCreditEntryInTx in the same transaction as acceptance;
 * it does not use this best-effort legacy wrapper.
 */
export interface TrialCreditGrantResult {
  /** 30 on the grant that actually fired, 0 on a replay. */
  creditedNow: number;
  /** true when this account had already been granted its trial credits. */
  duplicate: boolean;
  balanceCredits: number;
  creditAccountId: string;
}

export async function grantTrialCredits(userId: string): Promise<TrialCreditGrantResult> {
  return prisma.$transaction(async (tx) => {
    const account = await getOrCreateCreditAccountInTx(tx, userId);
    const posted = await postCreditEntryInTx(tx, {
      creditAccountId: account.id,
      type: "GRANT",
      amountCredits: TRIAL_CREDIT_GRANT,
      refType: "TRIAL",
      refId: userId,
      idempotencyKey: `credit-trial-grant:${account.id}`,
      memo:
        `7-day MAX trial: ${TRIAL_GRANT_EDITS} edits + ` +
        `${TRIAL_GRANT_PLATFORM_POSTS} boosted platform-posts = ${TRIAL_CREDIT_GRANT} credits`,
    });
    return {
      creditedNow: posted.duplicate ? 0 : TRIAL_CREDIT_GRANT,
      duplicate: posted.duplicate,
      balanceCredits: posted.account.balanceCredits.toNumber(),
      creditAccountId: account.id,
    };
  }, CREDIT_TX_OPTIONS);
}
