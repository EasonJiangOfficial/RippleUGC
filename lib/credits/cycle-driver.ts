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
 * ═══ EXPIRE FIRST, THEN GRANT. THIS ORDER IS NOT NEGOTIABLE. ═══════════════
 * `expireCycleCreditsInTx` sweeps `account.balanceCredits` IN FULL — it reads
 * the cached balance and posts the negative of it (cycle.ts:276-297). It takes
 * no plan and no amount; "expire" means "zero this account".
 *
 * So GRANT-THEN-EXPIRE destroys the grant it just made: the fresh allotment is
 * in `balanceCredits` by the time expiry reads it, and the user ends the run at
 * ZERO — the exact outcome this whole unit exists to prevent, and a silent one
 * (both calls report success; the ledger even balances).
 *
 * cycle.ts:20-28 is the same hazard seen from the other side: it explains that
 * `CreditCycleEvent` exists precisely so a LATE retry of 2026-07's expiry cannot
 * "cheerfully sweep 2026-08's fresh balance under 2026-07's name". The event row
 * makes the SECOND attempt safe. Nothing makes the FIRST attempt safe except
 * running expiry before the grant. There is a test named for this.
 *
 * ═══ IDEMPOTENCY IS STRUCTURAL, AND THE CADENCE LEANS ON IT ════════════════
 * Both calls are guarded by `CreditCycleEvent`'s UNIQUE (account, cycleKey,
 * kind), and `cycleKey` comes from the user's BILLING PERIOD (./billing-cycle.ts)
 * — not from the clock. Two consequences the schedule depends on:
 *
 *   - the driver runs DAILY, not monthly. On the ~29 days that are not a given
 *     user's anniversary, both calls are duplicate acks that write nothing. On
 *     the one day that is, they roll the cycle over. A missed day therefore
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
 * WORKER BOUNDARY: Prisma + sibling credit modules only. Runs in the Railway
 * worker process; enforced by `__tests__/boundary.test.ts`.
 */
import type { Plan } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { billingCycleKey } from "./billing-cycle";
import { expireCycleCreditsInTx, grantCycleCreditsInTx } from "./cycle";
import { CREDIT_EFFECTIVE_PLAN_SELECT, resolveEffectivePlan } from "./effective-plan";
import { CREDIT_METERED_PLANS } from "./plans";
import { CREDIT_TX_OPTIONS } from "./tx";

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
  /** Users whose previous cycle was newly closed. */
  expired: number;
  expiredCredits: number;
  expiryDuplicates: number;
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
 *   3. HAS A CREDIT ACCOUNT — the DOWNGRADE case, and the reason expiry takes no
 *      plan at all (cycle.ts:218-224). A user who dropped PRO → LITE mid-cycle
 *      still holds a real balance that must still expire; gating the sweep on
 *      "currently metered" would strand it on the account forever.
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

/** The shape `expireCycleCreditsInTx` returns, for the "nothing to close" case. */
const NO_EXPIRY = {
  duplicate: false,
  expiredCredits: 0,
  balanceCredits: 0,
  creditAccountId: "",
} as const;

/**
 * Roll ONE user's cycle over: close the period that ended, open the one that
 * started. Both in a SINGLE transaction, so a user is either fully rolled over
 * or completely untouched — never expired-but-not-granted, which would leave a
 * paying creator at zero until the next tick.
 *
 * ═══ THE DRIVER EXPIRES ONLY A CYCLE IT ACTUALLY OPENED ════════════════════
 * The obvious implementation closes `previousBillingCycleKey(user, now)`. It is
 * WRONG, and its first suite run proved it by zeroing every user's balance on
 * the SECOND tick. The mechanism:
 *
 *   tick 1 — the user has no CreditAccount yet. `expireCycleCreditsInTx`
 *            correctly no-ops (it must never provision an account as a side
 *            effect of a sweep, cycle.ts:249-254) and, having no account to
 *            hang it on, records NO `CreditCycleEvent`. The grant then creates
 *            the account and credits it.
 *   tick 2 — the same computed "previous" key comes round again. This time the
 *            account EXISTS and there is still no EXPIRY event for that key, so
 *            the structural guard does not fire and the sweep takes the whole
 *            fresh balance — under the name of a period the user never had.
 *
 * The guard cannot save us here: `CreditCycleEvent` makes a REPEATED expiry
 * safe, and this is a FIRST expiry of a cycle that was never granted.
 *
 * So the rule is stated positively instead: CLOSE THE MOST RECENT CYCLE THIS
 * ACCOUNT WAS ACTUALLY GRANTED, and only when that is not the cycle we are
 * about to open. That is sound in every case the computed key gets wrong:
 *
 *   - NEVER GRANTED (new account, or an account holding only purchased
 *     top-ups): there is no last grant, so nothing is swept. A balance we did
 *     not issue is not ours to expire on a period boundary we cannot locate.
 *   - STEADY STATE / SAME-DAY RE-RUN: the last grant IS the opening cycle, so
 *     the expiry leg is skipped outright rather than relying on a duplicate ack.
 *   - OUTAGE LONGER THAN A PERIOD: the last grant is two or more cycles back.
 *     A computed "previous" key would name a cycle that was never granted and
 *     skip the sweep, silently rolling a stale balance forward. This closes the
 *     real one.
 *
 * `cycleKey` is `YYYY-MM-DD` (./billing-cycle.ts), so lexicographic DESC over
 * the column is chronological — no date parsing, and it uses the existing
 * `(creditAccountId, createdAt)` / uniqueness indexes rather than a new one.
 */
async function rollUserCycle(user: CycleDriverUser, now: Date) {
  const openingKey = billingCycleKey(user, now);
  const plan = resolveEffectivePlan(user, now);

  return prisma.$transaction(async (tx) => {
    // (1) CLOSE the last cycle we opened, if it is not the one opening now.
    //     Deliberately takes NO plan — a downgraded PRO → LITE user still holds
    //     a real balance that must still expire (cycle.ts:218-224).
    const account = await tx.creditAccount.findUnique({ where: { userId: user.id } });
    let expiry: {
      duplicate: boolean;
      expiredCredits: number;
      balanceCredits: number;
      creditAccountId: string;
    } = { ...NO_EXPIRY };

    if (account) {
      const lastGrant = await tx.creditCycleEvent.findFirst({
        where: { creditAccountId: account.id, kind: "GRANT" },
        orderBy: { cycleKey: "desc" },
      });
      if (lastGrant && lastGrant.cycleKey !== openingKey) {
        expiry = await expireCycleCreditsInTx(tx, {
          userId: user.id,
          cycleKey: lastGrant.cycleKey,
        });
      }
    }

    // (2) OPEN the new period. MUST come second — see the file header.
    const grant = await grantCycleCreditsInTx(tx, {
      userId: user.id,
      plan,
      cycleKey: openingKey,
    });

    return { expiry, grant };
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
 * for the billing period they are currently in, and expires the one before it.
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
    expiryDuplicates: 0,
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
        const { expiry, grant } = await rollUserCycle(user, now);

        if (expiry.duplicate) {
          summary.expiryDuplicates += 1;
        } else if (expiry.expiredCredits > 0) {
          summary.expired += 1;
          summary.expiredCredits += expiry.expiredCredits;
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
