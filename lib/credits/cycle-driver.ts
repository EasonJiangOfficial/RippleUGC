/**
 * Hyper Credits — THE DRIVER. The thing that actually calls `grantCycleCredits`.
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * `lib/credits/cycle.ts` is a complete, tested cycle engine that, before this
 * module, had ZERO non-test callers. `lib/credits/account.ts:5-7` states the
 * consequence outright — "Nothing here ever gives a user credits — that is
 * `grantCycleCredits` and only `grantCycleCredits`." The CHARGE path was wired;
 * the GRANT path was not. Shipping that combination means every metered creator
 * sits at a 0 balance and `debitCredits` refuses INSUFFICIENT_CREDITS on their
 * first schedule attempt. This module is the missing call.
 *
 * ═══ A BOUNDARY RUN EXPIRES UNUSED PLAN, THEN GRANTS. PACKS STAY. ════════
 * ⚠️ 2026-09-18 — SECOND Q2. Unused CYCLE / PLAN_UPGRADE leftover dies at
 * the closing cycle. Purchased TOPUP packs and the trial grant stay.
 * Existing live balances are grandfathered as purchased
 * (`planBalanceCredits` defaults to 0).
 *
 * The cron calls `expireUnusedPlanCreditsInTx` on the last granted
 * `currentCycleKey` when it is strictly behind the period about to open,
 * then grants, in THE SAME transaction. Do NOT call operator
 * `expireCycleCreditsInTx` from this file — that zeros packs too.
 *
 * The split is asserted as a POSITIVE, NAMED PROPERTY in
 * `__tests__/cycle-driver.test.ts` ("A BOUNDARY RUN EXPIRES UNUSED PLAN
 * CREDITS AND KEEPS PACKS"). Re-adding a full-balance sweep fails those
 * tests.
 *
 * `expireCycleCredits` still EXISTS — as an operator/support capability for
 * fraud, chargebacks and account closure (see cycle.ts). It has no scheduled
 * caller and must not acquire one.
 *
 * ═══ WHERE A ROLLOVER CAP WOULD GO, IF THE OWNER EVER ASKS ════════════════
 * ⚠️ NOT IMPLEMENTED, AND DELIBERATELY SO — the owner asked for uncapped
 * rollover, full stop. Recorded here only so the next person does not have to
 * re-derive it: unlimited rollover means an unbounded liability (a MAX creator
 * banking 500/mo for a year holds 6,000 credits and can spend them in one
 * burst, and every credit is real COGS). If a cap is ever wanted, the ONE place
 * it belongs is `rollUserCycle` below — clamp AFTER the grant by posting a
 * single compensating ADJUSTMENT entry down to `k * monthlyCreditAllotment(plan)`,
 * inside the same transaction, guarded by its own CreditCycleEvent kind so it is
 * idempotent like everything else here. Do NOT implement it by shrinking the
 * grant (that makes `lifetimeGrantedCredits` lie) and do NOT implement it as a
 * direct write to `balanceCredits` (that breaks reconciliation forever).
 * Inactivity expiry is the other common mitigation and would instead be a new
 * operator-driven job calling the existing `expireCycleCredits` capability.
 * ⚠️ Either one raises the question this engine currently does not have to
 * answer — WHICH credits die first — and that is the dated-bucket schema change
 * cycle.ts's header warns about.
 *
 * ═══ A FREE TRIAL GETS NOTHING FROM THIS DRIVER ═══════════════════════════
 * ⚠️ 2026-08-13, superseding the 2026-08-08 rule that a trial-funded user was
 * granted `TRIAL_GRANT_CREDITS` under a `"trial"` cycle key. The owner took the
 * trial off the credit system entirely (*"honestly just dont even do credits
 * for the trial"*), so there is no trial grant, no trial cycle key, and
 * `lib/credits/trial-grant.ts` is deleted. `rollUserCycle` now SKIPS a
 * trial-funded user outright.
 *
 * ⚠️ SKIPPING IS NOT THE SAME AS DOING NOTHING, AND THE DIFFERENCE IS 190
 * CREDITS. `resolveEffectivePlan` returns MAX for an active trial regardless of
 * the stored column, and registration stores `plan: "MAX"` besides, so a
 * trialing row still reaches `rollUserCycle` through the ordinary PRO/MAX
 * clause. Without the explicit skip it would fall through to its plan's PAID
 * allotment — the same 2026-08-08 bug (then 500 credits) that took a dedicated
 * investigation to find, because credits ROLL OVER and nothing sweeps them.
 * Deleting the trial grant is exactly what re-arms that hazard, which is why
 * the skip is a guard in the code and not a note in a docblock.
 *
 * ═══ IDEMPOTENCY IS STRUCTURAL, AND THE CADENCE LEANS ON IT ════════════════
 * The grant is guarded by `CreditCycleEvent`'s UNIQUE (account, cycleKey, kind),
 * and `cycleKey` comes from the user's BILLING PERIOD (./billing-cycle.ts) — not
 * from the clock. ⚠️ REMOVING EXPIRY MADE THIS GUARD MORE LOAD-BEARING, NOT
 * LESS: there is no end-of-cycle sweep left to wash away a double-grant, so a
 * duplicate allotment is now PERMANENT. Two consequences the schedule depends
 * on:
 *
 *   - the driver runs DAILY, not monthly. On the ~29 days that are not a given
 *     user's anniversary, the grant is a duplicate ack that writes nothing. On
 *     the one day that is, it opens the new cycle. A missed day therefore
 *     SELF-HEALS on the next run instead of skipping a month, which a monthly
 *     cron cannot do;
 *   - a redelivered / overlapping / hand-re-run tick cannot double-grant, even
 *     though it invents no idempotency key of its own.
 *
 * Outage longer than a full billing period is the one case that does NOT
 * self-heal: the skipped cycle's grant is simply never made (its key is in the
 * past and nothing re-derives it). That is deliberate — back-filling grants for
 * a period the user could not have spent in is an operator decision, not a
 * cron's. `grantCycleCredits` takes an explicit `cycleKey` and `credits` for
 * exactly that manual case.
 *
 * ═══ BOUNDS (this iterates the user table) ═════════════════════════════════
 * See `CREDIT_CYCLE_PAGE_SIZE` / `CREDIT_CYCLE_CONCURRENCY` /
 * `CREDIT_CYCLE_MAX_USERS` below — each carries its own reason.
 *
 * WORKER BOUNDARY: Prisma + sibling credit modules + the PURE `@/lib/trial-gate`
 * (the same single exception `effective-plan.ts` and `trial-grant.ts` take).
 * Runs in the Railway worker process; enforced by `__tests__/boundary.test.ts`.
 */
import { Prisma, type Plan } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { billingCycleKey, formatCycleKey, nextBillingCycleKey } from "./billing-cycle";
// ⚠️ `expireCycleCreditsInTx` is NOT imported, and must not be. That function
// zeros PACKS. Unused-plan expiry is `expireUnusedPlanCreditsInTx`.
import { expireUnusedPlanCreditsInTx, grantCycleCreditsInTx } from "./cycle";
import { allotmentPlan, CREDIT_EFFECTIVE_PLAN_SELECT } from "./effective-plan";
import { CREDIT_METERED_PLANS } from "./plans";
import { CREDIT_TX_OPTIONS } from "./tx";
// PURE (zero imports) — the same single exception `effective-plan.ts` and
// `plans.ts` already take. See the worker-boundary note at the foot of this
// header.
import { isTrialFunded } from "@/lib/trial-gate";

/**
 * Rows fetched per cursor page.
 *
 * The whole table is NEVER materialised: pages are cursor-walked on the primary
 * key, so memory is bounded by this constant regardless of user count. 500 x ~6
 * scalar columns is a few hundred KB — small enough that the page is never the
 * constraint, large enough that a 100k-user table is 200 round trips rather than
 * 20,000.
 */
export const CREDIT_CYCLE_PAGE_SIZE = 500;

/**
 * Per-user transactions in flight at once.
 *
 * Each user is ONE short `$transaction` that takes up to two Postgres advisory
 * locks (`credit-account-create:<user>` and `credit-account:<account>`). The
 * binding resource is therefore the CONNECTION POOL, not CPU — and this process
 * is the Railway worker, which is concurrently running BullMQ publish jobs on
 * the same pool. 8 leaves the pool overwhelmingly to publishing while still
 * turning a 10k-user roll-over into minutes rather than an hour. A monthly job
 * that starves the publisher is as much an outage as one that OOMs.
 */
export const CREDIT_CYCLE_CONCURRENCY = 8;

/**
 * Hard ceiling on users touched in a single run.
 *
 * NOT a performance tuning knob — a blast-radius fuse. If the candidate
 * predicate below is ever widened by accident (say the `creditAccount` clause
 * loses its filter and matches every row), this stops the run at a bounded size
 * and reports `truncated: true` instead of quietly walking the entire user table
 * inside a money path. The cron logs it as an ERROR; the next tick resumes from
 * the start and, because every completed user is a duplicate ack, makes forward
 * progress anyway.
 */
export const CREDIT_CYCLE_MAX_USERS = 100_000;

export interface CreditCycleRunSummary {
  /** Candidate users actually examined. */
  scanned: number;
  /** Users who received a NEW grant this run (duplicates excluded). */
  granted: number;
  grantedCredits: number;
  /** Users whose grant for this cycle already existed — the steady state. */
  grantDuplicates: number;
  /** Users skipped because their EFFECTIVE plan is not credit-metered (Q8). */
  notMetered: number;
  /** Users whose leftover PLAN credits were swept this run (packs stay). */
  expired: number;
  expiredCredits: number;
  /** Users whose roll-over threw. The run CONTINUED past each one. */
  failed: number;
  /** True when `CREDIT_CYCLE_MAX_USERS` cut the run short. */
  truncated: boolean;
  durationMs: number;
}

export interface RunCreditCycleOptions {
  /** Injected by tests; the cron passes nothing and gets the real clock. */
  now?: Date;
  pageSize?: number;
  concurrency?: number;
  maxUsers?: number;
}

/** The columns the roll-over needs: the effective-plan inputs, plus the billing
 *  anchor. Kept as a named constant so it cannot drift from the type below. */
const CYCLE_DRIVER_SELECT = {
  id: true,
  createdAt: true,
  adminRole: true,
  ...CREDIT_EFFECTIVE_PLAN_SELECT,
} as const;

interface CycleDriverUser {
  id: string;
  createdAt: Date;
  adminRole: string | null;
  plan: Plan;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  trialDecisionMade: boolean;
}

/**
 * The candidate predicate — a deliberate SUPERSET of "is credit-metered today".
 *
 * The authority on metering is `resolveEffectivePlan` + `isCreditMeteredPlan`,
 * and neither is expressible in SQL (an active trial resolves to MAX no matter
 * what the stored column says; an un-decided expired trial resolves to FREE no
 * matter that the column says MAX). So this narrows the scan and the per-user
 * code decides. Each disjunct exists for a case the others miss:
 *
 *   1. stored PRO / MAX — the ordinary metered population.
 *   2. ⚠️ REMOVED 2026-08-13 — an ACTIVE trial. This disjunct existed to CATCH
 *      trialing users so they would be granted, because `resolveEffectivePlan`
 *      returns MAX for them regardless of the stored plan. The owner has since
 *      taken the trial off credits entirely ("just dont even do credits for the
 *      trial"), so a trialing account must be granted NOTHING and there is no
 *      reason to widen the nightly scan to find them. `rollUserCycle` remains
 *      the authority and skips any trialing row that clause (1) still admits —
 *      which is most of them, since registration stores `plan: "MAX"`.
 *   3. HAS A CREDIT ACCOUNT — kept, but ⚠️ NO LONGER LOAD-BEARING as of
 *      2026-07-31. It existed for the DOWNGRADE sweep: a user who dropped
 *      PRO → LITE still held a balance that had to expire. Under rollover that
 *      balance is simply KEPT, so a non-metered account holder is now a pure
 *      no-op that costs one skipped row per night. It is retained rather than
 *      deleted because it is the only clause that keeps every account holder
 *      visible to the money job — a returning subscriber, and any future
 *      per-account maintenance leg, cannot be silently missed. Delete it only
 *      with that trade made consciously.
 */
function candidateWhere(_now: Date) {
  return {
    OR: [
      { adminRole: "ADMIN" as const },
      { plan: { in: [...CREDIT_METERED_PLANS] } },
      // ⚠️ THIS OBJECT IS NOT TYPE-CHECKED. `candidateWhere` is built and
      // returned untyped, so a wrong relation name here does NOT fail the
      // build — it throws "Unknown argument" at QUERY time, on the credit-cycle
      // money job, in production. That is exactly what a merge briefly caused:
      // the User side of this relation was mis-declared as a LIST, and nothing
      // caught it until someone read the schema. If you rename or reshape
      // `User.creditAccount`, grep here by hand; the compiler will not help you.
      { creditAccount: { isNot: null } },
    ],
  };
}

/**
 * Roll ONE user's cycle over: OPEN the period that started, and that is all.
 *
 * ═══ THERE IS NO CLOSE LEG. THE BALANCE CARRIES. ══════════════════════════
 * ⚠️ 2026-07-31, reversing spec Q2. This function used to close the previous
 * cycle with `expireCycleCreditsInTx` first, and a great deal of care went into
 * WHICH cycle to close (the answer was "the most recent one this account was
 * actually granted", because a computed `previousBillingCycleKey` names periods
 * the user never had and zeroes them on the second tick). All of that is now
 * moot: nothing is closed, so there is no wrong cycle to close. The whole
 * hazard class went away with the leg.
 *
 * What remains is one grant, in one transaction, so a user is either granted or
 * completely untouched. It is still a transaction rather than a bare call
 * because the grant itself is two writes — the ledger entry and the
 * CreditCycleEvent — and they are all-or-nothing (cycle.ts).
 *
 * A boundary run expires leftover PLAN on the last granted cycle, then
 * grants the new period. Packs are not in `planBalanceCredits` and must
 * survive. Do not swap this for `expireCycleCreditsInTx`.
 */
async function rollUserCycle(candidate: CycleDriverUser, now: Date) {
  // ⚠️ THE ALLOTMENT FOLLOWS THE MONEY, NOT THE ENTITLEMENT — and this driver
  // reproduces the bug ON ITS OWN, which is why the call is here and not only
  // in `grantCreditsOnPlanActivation`. The trial exemption below is
  // `isTrialFunded`, which returns false for ANY truthy `stripeSubscriptionId`,
  // so a creator who converted to PRO mid-trial sails past it and would then be
  // resolved as MAX (an active `trialEndsAt` that `activatePro` never clears) —
  // 190 credits a month to a $149 subscriber, every month, permanently, because
  // credits roll over. See `allotmentPlan` (./effective-plan.ts).
  const candidatePlan = allotmentPlan(candidate, now);

  // Repair a Lite reset if the plan write committed but its immediate credit
  // reset failed. Credit-account holders are already included in this driver.
  if (candidate.plan === "LITE" && candidatePlan === "LITE") {
    const { resetPlanCreditsForLite } = await import("./lite-reset");
    const reset = await resetPlanCreditsForLite(candidate.id);
    return {
      grant: {
        skipped: true,
        reason: "NOT_CREDIT_METERED",
        plan: candidatePlan,
        duplicate: false,
        grantedCredits: 0,
        balanceCredits: 0,
        creditAccountId: null,
      },
      expiredCredits: reset.expiredCredits,
    } as const;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ⚠️ A FREE TRIAL IS NOT CREDIT-METERED AT ALL. GRANT IT NOTHING.
  //
  // Owner, 2026-08-13, verbatim: *"honestly just dont even do credits for the
  // trial, just do 5 posts actually posted"*. The trial is now metered by a
  // COUNT of posts that actually went out (lib/trial-posts.ts) and is outside
  // the credit system the way LITE is (`isCreditMeteredUser`,
  // lib/credits/plans.ts). `lib/credits/trial-grant.ts` — `grantTrialCredits`,
  // `TRIAL_GRANT_CREDITS`, `TRIAL_CYCLE_KEY` — is DELETED.
  //
  // ⚠️ THIS EARLY RETURN IS LOAD-BEARING, NOT TIDINESS. `resolveEffectivePlan`
  // returns MAX for an ACTIVE trial regardless of the stored column, and
  // registration stores `plan: "MAX"` besides — so a trialing row sails through
  // `candidateWhere`'s clause (1) and lands here resolved as MAX. Falling
  // through would hand every trialing signup MAX's FULL PAID ALLOTMENT (190
  // credits) on the first nightly tick, which is strictly WORSE than the grant
  // the owner just deleted. That is not hypothetical: this exact path once
  // granted 500 and it took a dedicated investigation to notice, because
  // credits ROLL OVER and nothing sweeps them — a trialing user who never paid
  // a cent would bank the allotment and spend it after converting.
  //
  // ⚠️ ANY truthy `stripeSubscriptionId` disqualifies the exemption — a real
  // `sub_`, the `admin-override` sentinel, `dual-account-max`. A comped or
  // operator-granted account is somebody's deliberate decision, not a free
  // trial, and keeps its full paid allotment. Same truthiness test
  // `needsTrialDecision` uses, on purpose (lib/trial-gate.ts#isTrialFunded).
  //
  // ⛔⛔ 2026-08-31 — THIS EARLY RETURN IS NOW THE *ONLY* THING BETWEEN A
  // TRIALING SIGNUP AND A PAID MAX ALLOTMENT. DO NOT DELETE IT.
  //
  // The owner put the trial back ON credits that day (*"trial is run out of
  // time"* / *"but still issue credits"*), so `isCreditMeteredUser` is TRUE for
  // a trialing MAX again and `debitCreditsInTx` charges them for real. Every
  // OTHER guard that used to make this return redundant is therefore gone. The
  // path it still blocks is unchanged and still real: `candidateWhere`'s clause
  // (1) admits every trialing row (registration stores `plan: "MAX"`),
  // `allotmentPlan` resolves them to MAX, and `grantCycleCreditsInTx` would
  // hand them MAX's FULL MONTHLY ALLOTMENT — every month, permanently, because
  // credits roll over and nothing sweeps them.
  //
  // ⚠️ "ISSUE THEM" MEANT ONE GRANT, NOT AN ALLOWANCE. A trial is funded ONCE,
  // with `TRIAL_CREDIT_GRANT` (30), by `grantTrialCredits`
  // (lib/credits/activation.ts) at the moment the trial starts. That grant
  // carries NO `cycleKey` and writes NO `CreditCycleEvent`, precisely so it can
  // never be mistaken for this period's allotment or consume a billing period.
  // A monthly top-up on top of it would be an accident, not a decision.
  //
  // ⚠️ NOBODY IS STARVED BY THIS. A trial that ENDS undecided resolves to FREE
  // and was never granted an allotment anyway; a trial that CONVERTS gets its
  // paid allotment from `grantCreditsOnPlanActivation` on the day it converts
  // (the Stripe webhook + checkout route), not from this cron.
  //
  // Reported as the existing `NOT_CREDIT_METERED` skip rather than a new
  // variant, because that is precisely what is true of the account — the same
  // answer `grantCycleCreditsInTx` gives for LITE, for the same reason.
  // ══════════════════════════════════════════════════════════════════════════
  if (isTrialFunded(candidate, now)) {
    return {
      grant: {
        skipped: true,
        reason: "NOT_CREDIT_METERED",
        plan: candidatePlan,
        duplicate: false,
        grantedCredits: 0,
        balanceCredits: 0,
        creditAccountId: null,
      },
      expiredCredits: 0,
    } as const;
  }

  return prisma.$transaction(async (tx) => {
    // Serialize plan writers without blocking a first CreditAccount insert's
    // FK KEY SHARE lock (its creator may already hold the advisory lock).
    await tx.$executeRaw(Prisma.sql`SELECT id FROM "User" WHERE id = ${candidate.id} FOR NO KEY UPDATE`);
    const user = await tx.user.findUnique({ where: { id: candidate.id }, select: CYCLE_DRIVER_SELECT });
    if (!user) throw new Error(`Credit-cycle user ${candidate.id} disappeared`);
    const plan = allotmentPlan(user, now);
    if (user.plan === "LITE" && plan === "LITE") {
      const { resetPlanCreditsForLiteInTx } = await import("./lite-reset");
      const reset = await resetPlanCreditsForLiteInTx(tx, user.id);
      return {
        grant: { skipped: true, reason: "NOT_CREDIT_METERED", plan, duplicate: false,
          grantedCredits: 0, balanceCredits: 0, creditAccountId: null },
        expiredCredits: reset.expiredCredits,
      } as const;
    }
    if (isTrialFunded(user, now)) {
      return {
        grant: { skipped: true, reason: "NOT_CREDIT_METERED", plan, duplicate: false,
          grantedCredits: 0, balanceCredits: 0, creditAccountId: null },
        expiredCredits: 0,
      } as const;
    }
    const cycleKey = billingCycleKey(user, now);

    // ══════════════════════════════════════════════════════════════════════════
    // ⚠️ ACTIVATION MAY ALREADY HAVE PAID FOR A LATER PERIOD. DO NOT RE-OPEN
    // THE ONE BEHIND IT.
    //
    // `grantCreditsOnPlanActivation` defers the FIRST grant of a subscription to
    // the period that is about to open, because the one the payer is standing in
    // opened before they paid (lib/credits/activation.ts#activationCycleKey). The
    // CreditCycleEvent guard cannot see that on its own: the containing period's
    // key is genuinely unclaimed, so without this the cron would grant it too —
    // exactly the second allotment the deferral exists to prevent.
    //
    // `currentCycleKey` is written ONLY by a cycle grant (cycle.ts's
    // `setCurrentCycleKey`, in the same CAS write as the ledger entry), and keys
    // are `YYYY-MM-DD`, so a string comparison is chronological.
    //
    // ⚠️ STRICTLY GREATER, NOT `>=`, AND THAT IS LOAD-BEARING. The EQUAL case is
    // the ordinary duplicate and must keep flowing through
    // `grantCycleCreditsInTx`, which decides it against the CreditCycleEvent
    // itself — the durable record. A half-written grant (ledger entry posted, the
    // event's write lost) leaves `currentCycleKey` set with no event, and only
    // the engine's own check knows the retry is still owed.
    //
    // ⚠️ THIS IS NOT A SWEEP. The file header warns against reading the account
    // here to decide whether to expire something; nothing below reads a BALANCE
    // and nothing writes a negative entry. It reads which period was last
    // granted, and can only ever make the driver do LESS.
    // ══════════════════════════════════════════════════════════════════════════
    const account = await tx.creditAccount.findUnique({ where: { userId: user.id } });
    if (account?.currentCycleKey && account.currentCycleKey > cycleKey) {
      return {
        grant: {
          skipped: false,
          duplicate: true,
          grantedCredits: 0,
          balanceCredits: account.balanceCredits.toNumber(),
          creditAccountId: account.id,
        },
        expiredCredits: 0,
      } as const;
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ⚠️ A FIRST-EVER GRANT PAYS FOR THE PERIOD ABOUT TO OPEN, NOT THE ONE THIS
    //    USER IS ALREADY STANDING IN. THIS IS THE V2-CUTOVER RULE.
    //
    // Until 2026-08-15 this granted `cycleKey` unconditionally, and at cutover
    // that was worth $5.4k–$11.4k of free credits, once, permanently:
    //
    //   - on cutover night NO subscriber has a `CreditAccount`, so nothing above
    //     can defer anything — `currentCycleKey` is null and the strictly-greater
    //     guard cannot fire;
    //   - the tick therefore opened the period they were ALREADY MID-WAY THROUGH
    //     — a period that began before credits existed in the product at all;
    //   - days later their `createdAt` anniversary opened the NEXT period and
    //     granted again. TWO allotments inside ONE Stripe billing month, and
    //     credits ROLL OVER with no cap and no scheduled `expireCycleCredits`,
    //     so the extra month never washes out.
    //
    // `activation.ts#activationCycleKey` already states the rule for the
    // checkout path — "the period you are standing in opened before you paid" —
    // and this is the same rule for the cron. Making them agree is the whole
    // fix: the cutover grant and the next billing turnover become ONE event.
    //
    // ⚠️ IT DEFERS THE PERIOD, NEVER THE MONEY. The grant still lands on the
    // FIRST tick, in full. Skipping instead would remove the double grant by
    // handing every existing subscriber a zero balance for up to 30 days — and
    // credits gate scheduling, so that is an outage, not a saving.
    //
    // ⚠️ THE TEST IS `currentCycleKey`, NOT "does an account exist". An account
    // is materialised by a purchased TOP-UP too (`getOrCreateCreditAccount`),
    // and that user has still never been granted a cycle. `currentCycleKey` is
    // written ONLY by a cycle grant, in the same CAS write as the ledger entry
    // (cycle.ts#setCurrentCycleKey), so null here means "no completed grant,
    // ever" — including for the half-written-grant case, which sets it.
    //
    // ⚠️ IT IS ONE-TIME AND SELF-LIMITING. The deferred key is written to
    // `currentCycleKey`, so the ~29 remaining ticks before that period opens hit
    // the strictly-greater guard above and write nothing, and from the second
    // period on every boundary grants normally.
    // ══════════════════════════════════════════════════════════════════════════
    const neverGranted = !account?.currentCycleKey;
    const periodOpenedToday = cycleKey === formatCycleKey(now);
    const grantKey =
      neverGranted && !periodOpenedToday ? nextBillingCycleKey(user, now) : cycleKey;

    // CLOSE leftover PLAN on the last granted cycle, then OPEN the new period.
    // Expire even if the user is now LITE/FREE — packs stay, unused plan dies.
    // Same transaction as the grant so a crash cannot expire without granting
    // (or grant without expiring) for a metered user.
    let expiredCredits = 0;
    if (account?.currentCycleKey && account.currentCycleKey < grantKey) {
      const expiry = await expireUnusedPlanCreditsInTx(tx, {
        userId: user.id,
        cycleKey: account.currentCycleKey,
      });
      if (!expiry.duplicate) expiredCredits = expiry.expiredCredits;
    }

    const grant = await grantCycleCreditsInTx(tx, {
      userId: user.id,
      plan,
      cycleKey: grantKey,
    });

    return { grant, expiredCredits };
  }, CREDIT_TX_OPTIONS);
}

/** Run `fn` over `items` with at most `limit` in flight. Rejections are the
 *  caller's to handle — `runCreditCycle` catches per user before this sees one. */
async function mapWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      await fn(items[i]);
    }
  });
  await Promise.all(workers);
}

/**
 * THE MONTHLY ROLL-OVER, run daily. Grants each metered creator their allotment
 * for the billing period they are currently in. ⚠️ IT EXPIRES NOTHING — credits
 * roll over as of 2026-07-31 (reverses spec Q2); see the file header.
 *
 * ─── PARTIAL FAILURE: ISOLATE AND CONTINUE, NEVER ABORT ───────────────────
 * One user's roll-over failing must not cost every later user their month. A
 * stale-version race, a lock timeout, or a single corrupt account would
 * otherwise take out an unbounded suffix of the run — and because the driver is
 * ordered by id, it would be the SAME suffix every night until someone noticed.
 *
 * So each user is independently try/caught: the error is logged with the user id
 * and counted into `failed`, and the walk continues. The caller (the cron) is
 * responsible for alerting on a non-zero `failed`. This is safe precisely
 * BECAUSE each user is its own transaction and the operation is idempotent — a
 * failed user is retried, correctly, on the next tick.
 *
 * The one thing that DOES abort the run is a page read failing, which is not a
 * per-user condition and means the database is unavailable.
 */
export async function runCreditCycle(
  options: RunCreditCycleOptions = {},
): Promise<CreditCycleRunSummary> {
  const now = options.now ?? new Date();
  const pageSize = options.pageSize ?? CREDIT_CYCLE_PAGE_SIZE;
  const concurrency = options.concurrency ?? CREDIT_CYCLE_CONCURRENCY;
  const maxUsers = options.maxUsers ?? CREDIT_CYCLE_MAX_USERS;
  const startedAt = Date.now();

  const summary: CreditCycleRunSummary = {
    scanned: 0,
    granted: 0,
    grantedCredits: 0,
    grantDuplicates: 0,
    notMetered: 0,
    expired: 0,
    expiredCredits: 0,
    failed: 0,
    truncated: false,
    durationMs: 0,
  };

  let cursor: string | undefined;

  for (;;) {
    if (summary.scanned >= maxUsers) {
      summary.truncated = true;
      break;
    }

    const take = Math.min(pageSize, maxUsers - summary.scanned);
    const page = (await prisma.user.findMany({
      where: candidateWhere(now),
      select: CYCLE_DRIVER_SELECT,
      orderBy: { id: "asc" },
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    })) as unknown as CycleDriverUser[];

    if (page.length === 0) break;
    cursor = page[page.length - 1].id;
    summary.scanned += page.length;

    await mapWithConcurrency(page, concurrency, async (user) => {
      try {
        const { grant, expiredCredits } = await rollUserCycle(user, now);
        if (expiredCredits > 0) {
          summary.expired += 1;
          summary.expiredCredits += expiredCredits;
        }

        if (grant.skipped) {
          summary.notMetered += 1;
        } else if (grant.duplicate) {
          summary.grantDuplicates += 1;
        } else {
          summary.granted += 1;
          summary.grantedCredits += grant.grantedCredits;
        }
      } catch (err) {
        // ISOLATED, COUNTED, AND THE RUN CONTINUES. See the docblock.
        summary.failed += 1;
        console.error(
          `[credit-cycle] roll-over FAILED for user ${user.id} ` +
            `(cycle ${billingCycleKey(user, now)}): ` +
            `${err instanceof Error ? err.message : String(err)} — ` +
            `continuing; this user retries on the next tick.`,
          err,
        );
      }
    });

    if (page.length < take) break;
  }

  summary.durationMs = Date.now() - startedAt;
  return summary;
}
