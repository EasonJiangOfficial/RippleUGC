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
 * ═══ A BOUNDARY RUN GRANTS. IT EXPIRES NOTHING. CREDITS ROLL OVER. ════════
 * ⚠️ 2026-07-31 — THIS REVERSES OWNER SPEC Q2 ("Monthly allotment + top-ups,
 * unused expire"). The owner changed their mind: credits ROLL OVER, purchased
 * TOPUP credits included. This driver used to close the previous cycle with
 * `expireCycleCreditsInTx` before opening the new one; THAT LEG IS GONE. A
 * boundary run now does exactly one thing — grant the new allowance — and the
 * balance accumulates without limit.
 *
 * The rollover is asserted as a POSITIVE, NAMED PROPERTY in
 * `__tests__/cycle-driver.test.ts` ("A BOUNDARY RUN EXPIRES NOTHING", "a balance
 * carries across TWO consecutive boundaries", "purchased TOPUP credits survive a
 * boundary"), not left as an absence of code. Re-adding a sweep here fails those
 * tests, which is the point: a stale comment claiming credits expire is how
 * somebody re-adds expiry in three months.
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
 * ═══ A FREE TRIAL IS NOT A PAID MONTH ═════════════════════════════════════
 * ⚠️ 2026-08-08. A TRIAL-FUNDED user (no `stripeSubscriptionId` of any kind and
 * a trial still running) is granted `TRIAL_GRANT_CREDITS` under the `"trial"`
 * cycle key, NOT their plan's paid allotment under a billing key. Before this,
 * `resolveEffectivePlan`'s (correct) "an active trial is MAX" combined with
 * `candidateWhere`'s (correct) trial disjunct to hand every trialing signup 500
 * credits on the first nightly tick — ON TOP of the 25 registration had already
 * granted under a different key, so nothing collided and nothing noticed.
 *
 * That mattered because of ONE line item: an EDIT costs 4 credits and accrues
 * REAL CASH to a human editor. 500 extra credits is 125 extra edits, i.e. the
 * owner's intended $17.50 subsidy per trial signup against a possible $458.50.
 * And under rollover the surplus never expires, so it survived the trial.
 *
 * See `rollUserCycle` for why nobody is starved by this and why it makes the
 * driver KEEP the promise `lib/credits/trial-grant.ts` makes on its behalf.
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
import type { Plan } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { billingCycleKey } from "./billing-cycle";
// ⚠️ `expireCycleCreditsInTx` is NOT imported, and must not be. Credits roll
// over (2026-07-31, reverses spec Q2); expiry is an operator capability with no
// scheduled caller. See the header.
import { grantCycleCreditsInTx } from "./cycle";
import { CREDIT_EFFECTIVE_PLAN_SELECT, resolveEffectivePlan } from "./effective-plan";
import { CREDIT_METERED_PLANS } from "./plans";
import { TRIAL_CYCLE_KEY, TRIAL_GRANT_CREDITS } from "./trial-grant";
import { CREDIT_TX_OPTIONS } from "./tx";
// PURE (zero imports) — the same single exception `effective-plan.ts` and
// `trial-grant.ts` already take. See the worker-boundary note at the foot of
// this header.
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
  // ⚠️ THERE ARE DELIBERATELY NO `expired` / `expiredCredits` / `expiryDuplicates`
  // COUNTERS. They existed until 2026-07-31 and were removed with the expiry
  // leg: credits roll over, so a boundary run can never expire anything and a
  // counter that is structurally always 0 is worse than no counter — it reads
  // like the sweep ran and found nothing. If you are adding them back, you are
  // adding cycle expiry back; read the header first.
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
  ...CREDIT_EFFECTIVE_PLAN_SELECT,
} as const;

interface CycleDriverUser {
  id: string;
  createdAt: Date;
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
 *   2. an ACTIVE trial — `resolveEffectivePlan` returns MAX for these
 *      REGARDLESS of the stored plan, so a stored-FREE trialing user is metered
 *      and clause (1) would miss them entirely.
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
function candidateWhere(now: Date) {
  return {
    OR: [
      { plan: { in: [...CREDIT_METERED_PLANS] } },
      { trialEndsAt: { gt: now } },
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
 * ⚠️ A boundary run reads no balance and writes no negative entry. If you find
 * yourself adding a `creditAccount.findUnique` here to decide whether to sweep
 * something, you are re-adding cycle expiry. Read the file header.
 */
async function rollUserCycle(user: CycleDriverUser, now: Date) {
  const plan = resolveEffectivePlan(user, now);

  // ══════════════════════════════════════════════════════════════════════════
  // ⚠️ A FREE TRIAL IS NOT A PAID MONTH. IT IS FUNDED BY THE TRIAL GRANT.
  //
  // `resolveEffectivePlan` returns MAX for an ACTIVE trial regardless of the
  // stored column, and `candidateWhere`'s trial disjunct deliberately finds
  // those users — both correct, and together they used to hand every trialing
  // signup MAX's FULL PAID ALLOTMENT (500 credits) on the first nightly tick
  // after registration. Registration had already granted 25
  // (`TRIAL_GRANT_CREDITS` — exactly 5 posts + 5 edits) under a DIFFERENT cycle
  // key, so the two never collided and the trial silently ran on 525.
  //
  // That is not a rounding error, it is the trial's entire premise:
  //   · owner (2026-08-08) "they get five posts autoposted for free … I'm going
  //     to have to subsidize [the auto-editing]". 500 extra credits is 125 more
  //     edits, and every delivered edit accrues REAL CASH to a human editor
  //     (EDITOR_PAY_RATE_CENTS_V3 = 350). $17.50 of intended subsidy became
  //     $458.50 of possible liability per signup;
  //   · credits ROLL OVER and nothing sweeps them, so a trialing user who never
  //     paid a cent could bank 500 credits and spend them after converting.
  //
  // So a TRIAL-FUNDED user (no subscription id of any kind, trial still
  // running) is granted THEIR OWN allotment under THEIR OWN cycle key. Three
  // consequences, all deliberate:
  //   1. IT IS THE RIGHT AMOUNT. `TRIAL_GRANT_CREDITS`, the same number
  //      registration hands out, derived from the same rate table.
  //   2. IT IS A NO-OP FOR AN ORDINARY SIGNUP. Registration already posted the
  //      (account, "trial", GRANT) event, so this is a duplicate ack that
  //      writes nothing — counted in `grantDuplicates`, like every other
  //      steady-state user.
  //   3. IT KEEPS THE DRIVER'S PROMISE INSTEAD OF BREAKING IT.
  //      `lib/credits/trial-grant.ts` tells its caller a failed registration
  //      grant is survivable because "the nightly cycle driver re-grants this
  //      creator's allotment on its next tick". It did — at 20x the intended
  //      amount. Now it re-grants the ACTUAL trial allotment, so a creator whose
  //      registration grant threw (and a creator handed a fresh trial by
  //      `lib/connected-account/trial-restore.ts`, which writes no credits at
  //      all) is still funded, and funded correctly.
  //
  // ⚠️ ANY truthy `stripeSubscriptionId` disqualifies — a real `sub_`, the
  // `admin-override` sentinel, `dual-account-max`. A comped or operator-granted
  // account is somebody's deliberate decision, not a free trial, and keeps the
  // full paid allotment. Same truthiness test `needsTrialDecision` uses, on
  // purpose (lib/trial-gate.ts#isTrialFunded).
  //
  // ⚠️ NOBODY IS STARVED BY THIS. A trial that ENDS undecided resolves to FREE
  // and was never granted anyway; a trial that converts gets its paid allotment
  // from `grantCreditsOnPlanActivation` on the day it converts (the Stripe
  // webhook + checkout route), not from this cron.
  // ══════════════════════════════════════════════════════════════════════════
  const trialFunded = isTrialFunded(user, now);
  const openingKey = trialFunded ? TRIAL_CYCLE_KEY : billingCycleKey(user, now);

  return prisma.$transaction(async (tx) => {
    // OPEN the new period. Idempotent per (account, cycleKey, GRANT) — and that
    // guard is now the ONLY thing standing between a redelivered tick and a
    // permanent double allotment, because nothing sweeps it back.
    const grant = await grantCycleCreditsInTx(tx, {
      userId: user.id,
      plan,
      cycleKey: openingKey,
      // Omitted for a paying seat, so the allotment still comes from the
      // owner's table (Q7: PRO 100, MAX 500) and this driver never restates it.
      ...(trialFunded ? { credits: TRIAL_GRANT_CREDITS } : {}),
    });

    return { grant };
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
        const { grant } = await rollUserCycle(user, now);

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
            // The key this user was ACTUALLY rolled under, so a trial-funded
            // failure is not logged against a billing period it never touched.
            `(cycle ${isTrialFunded(user, now) ? TRIAL_CYCLE_KEY : billingCycleKey(user, now)}): ` +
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
