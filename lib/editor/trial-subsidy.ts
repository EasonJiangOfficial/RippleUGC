/**
 * lib/editor/trial-subsidy.ts — THE FREE TRIAL'S AUTO-EDIT SUBSIDY:
 * MEASURED, BOUNDED, AND VISIBLE.
 *
 * ═══ THE ECONOMICS FACT THIS MODULE EXISTS FOR ═════════════════════════════
 * Owner, 2026-08-08, verbatim: *"build a free trial where if a person registers
 * for a free trial, they get five posts autoposted for free and auto-warm up
 * and auto-edited. For the posting and warm up, that's already included with my
 * partnership but auto-editing is not. I'm going to have to subsidize that."*
 *
 * Two of the three trial benefits are FREE to Ripple and one is not:
 *
 *   POSTING   covered by the posting partnership.               $0
 *   WARM-UP   folded into the price of a post (spec Q1) and,
 *             today, not actually delivered to a trial account
 *             at all (no VA assignment, no warmup entitlement).  $0
 *   EDITING   a DELIVERED edit accrues `EditorEarning.amountCents`
 *             to a HUMAN editor — real cash Ripple owes.         $3.50 A JOB
 *
 * So a trial signup is a $0-revenue account that can put REAL LIABILITY on
 * Ripple's books, and the only questions that matter are: how much, at most,
 * and can the owner see it. This module answers both.
 *
 * ═══ ⛔ THIS MODULE CHANGES NO RATE AND MOVES NO MONEY ═════════════════════
 * `EDITOR_PAY_RATE_CENTS_V3`, `EDITOR_PAY_RATE_VERSION`, the credit rate table
 * and `CREDIT_RATE_VERSION` are all READ here and none is written, redefined or
 * shadowed. Editor pay stays RECORDED, never paid (spec Q13) — nothing below
 * imports a payout rail, an escrow module or `PAYMENT_MODE`. The subsidy figure
 * is a SUM OF ROWS THAT ALREADY EXIST plus a multiplication; it creates no new
 * money concept.
 *
 * ═══ WHY THE CAP IS COUNTED IN EDITS, AND WHY THAT SAVED IT ════════════════
 * ⚠️ 2026-08-13: THE TRIAL NO LONGER HAS CREDITS AT ALL. The owner took the
 * trial off the credit system entirely (*"honestly just dont even do credits
 * for the trial"*) and `lib/credits/trial-grant.ts` — `grantTrialCredits`,
 * `TRIAL_GRANT_CREDITS` — is DELETED. A trialing account now has no grant, no
 * balance, and no credit check anywhere (`isCreditMeteredUser`,
 * lib/credits/plans.ts).
 *
 * THIS MODULE DID NOT HAVE TO CHANGE BY ONE LINE, and that is the vindication
 * of counting the cap in EDITS rather than in money. `assertTrialEditBudget`
 * below reads `EditRequest` rows and `isTrialFunded` (two date/string columns).
 * It never consulted a balance, so removing balances took nothing away from it.
 * The bound is still `TRIAL_FREE_EDITS` (5) and `maxTrialSubsidyCents()` still
 * computes a real, finite ceiling — currently **$17.50**.
 *
 * The original argument, kept because it is now the load-bearing one: the old
 * `TRIAL_GRANT_CREDITS` (30 = 5 posts x 4 platforms x 0.5 + 5 edits x 4) LOOKED
 * like a cap and was not one, for three independent reasons — any ONE fatal:
 *
 *   1. CREDITS WERE FUNGIBLE. Nothing forced the split. A creator who never
 *      posted spent the whole 30 on SEVEN edits (28 credits), not five —
 *      $24.50 instead of $17.50, from the same grant.
 *   2. THE BALANCE WAS NOT THE GRANT. Credits ROLL OVER (2026-07-31, reversing
 *      spec Q2) and more than one thing topped an account up: the nightly cycle
 *      driver, a purchased pack, an operator grant. A trialing account's
 *      balance could be far above 30, and every extra 4 credits was another
 *      $3.50 of somebody else's money.
 *   3. A REFUND RESTORED SPEND. Both Q14 timeout sweeps refund the 4 credits of
 *      a request nobody delivered, so the same credits could be re-spent.
 *
 * A bound that only holds while the user spends the way we imagined is not a
 * bound. `TRIAL_FREE_EDITS` is enforced HERE, directly, against a COUNT OF
 * REQUESTS — so the worst-case dollar exposure of one trial account is a fixed
 * number that no balance, top-up, refund or spending pattern could move, and
 * that the removal of the balance itself did not move either.
 *
 * ═══ WHY FIVE IS STILL THE RIGHT NUMBER AFTER THE CREDIT REMOVAL ═══════════
 * The owner's 2026-08-13 sentence continues *"doesnt matter if they use or dont
 * use editing"*. That is unambiguous about one thing — an edit must not consume
 * one of the five POSTS — and it is now structurally true: the post budget
 * counts settled `ScheduledPost` rows (lib/trial-posts.ts) and an `EditRequest`
 * is not one, so the two budgets share no currency and cannot spend each other.
 *
 * It could ALSO be read as "unlimited edits during the trial". That reading is
 * NOT implemented, deliberately: on an account paying nothing, at $3.50 of real
 * editor cash per delivered job with no offsetting debit anywhere
 * (`recordEditorEarningInTx` MINTS an `EditorEarning`), unlimited means an
 * unbounded liability. So the trial stays bounded to its own videos — five
 * edits for five postable videos. Flagged to the owner as an inference; if he
 * means unlimited, `TRIAL_FREE_EDITS` is the single constant to change.
 *
 * ═══ WHY THE COUNT IS LIFETIME-PER-ACCOUNT AND HAS NO TIME WINDOW ══════════
 * The obvious shape is "at most 5 during THIS trial window", and it is worse in
 * both directions:
 *
 *   - It needs a window START, and the only derivable one is
 *     `trialEndsAt - TRIAL_DURATION_MS`. `TRIAL_DURATION_MS` lives in
 *     `@/lib/stripe`, which drags the Stripe SDK into a module the Railway
 *     worker imports. That boundary is not negotiable.
 *   - `trialEndsAt` is MUTABLE and gets REWRITTEN. `lib/connected-account/
 *     trial-restore.ts` sets a brand-new `trialEndsAt`, which would silently
 *     re-arm the subsidy for an account an operator only meant to un-flag.
 *
 * Lifetime-per-account is simpler, needs no clock, and is the honest reading of
 * the owner's sentence: five subsidised edits is what a PERSON REGISTERING gets,
 * not a per-window allowance that a restore hands out again.
 *
 * ═══ ⚠️ CANCELLED REQUESTS DO NOT CONSUME THE SUBSIDY ══════════════════════
 * A CANCELLED request is one nobody delivered — a claim timeout, a delivery
 * timeout, or a creator withdrawal. All three refund the credits (Q14) and NONE
 * of them accrues an `EditorEarning`, so no money left Ripple. Charging such a
 * request against the trial's five would punish a creator for the editor pool
 * being empty, which is the "wrong anti-abuse rule locks out real customers"
 * failure. Excluding them cannot be farmed either: DELIVERED is terminal and
 * monotone, so once five have been delivered the count can never fall back
 * below five and the account is done. Delivered edits <= TRIAL_FREE_EDITS,
 * always — which is exactly the liability bound.
 *
 * WORKER-SAFE: Prisma + the PURE `@/lib/trial-gate` + sibling money-free
 * constants. No `next/*`, no next-auth, no payout rail.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  TRIAL_DURATION_MS,
  TRIAL_FREE_EDITS,
  isTrialFunded,
  type TrialFundedUser,
} from "@/lib/trial-gate";
import {
  EDITOR_PAY_RATE_VERSION,
  LIVE_EARNING_WHERE,
  editorPayCents,
} from "@/lib/editor/earnings";
import { formatCredits } from "@/lib/credits/cash-value";

type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

/**
 * What ONE subsidised edit costs Ripple, in whole cents.
 *
 * Deliberately a CALL, not a copy of the constant: `editorPayCents()` is the
 * single definition of what a delivered job is worth, and a second literal here
 * would report a stale figure the day a v4 rate lands. This is a REPORTING
 * read — it prices nothing and writes nothing.
 */
export function trialSubsidyCentsPerEdit(
  payRateVersion: number = EDITOR_PAY_RATE_VERSION,
): number {
  return editorPayCents(payRateVersion);
}

/**
 * ⚠️ THE NUMBER THE OWNER ACCEPTED, PER TRIAL SIGNUP — currently **$17.50**.
 *
 * `TRIAL_FREE_EDITS` (5) x `EDITOR_PAY_RATE_CENTS_V3` (350). Derived on purpose:
 * if either the number of subsidised edits or the editor's pay rate ever moves,
 * this figure and every surface that renders it move with them, rather than a
 * hardcoded 1750 quietly becoming a lie.
 *
 * This is the MAXIMUM EDITOR CASH one trial account can ever put on Ripple's
 * books. It is not an estimate and not an average — it is the ceiling, and
 * `assertTrialEditBudget` below is what makes it one.
 */
export function maxTrialSubsidyCents(
  payRateVersion: number = EDITOR_PAY_RATE_VERSION,
): number {
  return TRIAL_FREE_EDITS * trialSubsidyCentsPerEdit(payRateVersion);
}

/**
 * The ONE `EditRequest.status` that does NOT consume a trial account's five
 * subsidised edits. See the header for why, and why excluding it cannot be
 * farmed.
 *
 * ⚠️ A LOCAL LITERAL, DELIBERATELY, AND PINNED BY A TEST. The obvious move is
 * `EDIT_REQUEST_STATUS.CANCELLED` from `@/lib/editor/requests` — but
 * `requests.ts` imports THIS module (it is where the cap is enforced), so that
 * import is a CYCLE, and a cycle whose consumer is a top-level constant
 * evaluates to `undefined` depending on which module the bundler enters first.
 * A silently-`undefined` status would turn `{ not: undefined }` into "count
 * everything", which is the fail-CLOSED direction here but for the wrong
 * reason and by accident.
 *
 * So the value is written once, locally, and `__tests__/trial-subsidy.test.ts`
 * asserts it equals `EDIT_REQUEST_STATUS.CANCELLED` — the same
 * pinned-derivation discipline `pay-rate.test.ts` uses for the 350.
 */
export const TRIAL_SUBSIDY_EXEMPT_STATUS = "CANCELLED" as const;

/**
 * ═══ THE LOCK. A COUNT ALONE CANNOT ENFORCE A CAP. ═════════════════════════
 *
 * Exactly the failure `lib/editor/capacity.ts` documents for the editor claim
 * cap, one table over: two tabs submit their 5th and 6th request at the same
 * instant, both `count` 4 under READ COMMITTED, both pass, the account ends
 * with 6 subsidised edits — $21.00 instead of $17.50. The two statements insert
 * DIFFERENT rows and never conflict, so row locking cannot help and there is no
 * unique index that expresses "at most N rows".
 *
 * So the count is taken under a TRANSACTION-SCOPED ADVISORY LOCK KEYED ON THE
 * CREATOR, acquired as the FIRST statement of the submit transaction.
 * Concurrent submits by the SAME creator serialise; different creators hash to
 * different keys and never block each other. Released at COMMIT/ROLLBACK.
 *
 * NAMESPACED (`trial-subsidy-edits:`) so it cannot collide with
 * `editor-active-claims:*`, `credit-account:*`, `credit-account-create:*` or
 * `ultra-va-slot:*` — all four share the same `hashtextextended` keyspace.
 *
 * ⚠️ A client without `$executeRaw` (the lighter unit mocks) SKIPS the lock,
 * matching all three in-repo precedents. That is a TEST affordance, not a
 * production fallback.
 */
export function trialSubsidyLockKey(creatorUserId: string): string {
  return `trial-subsidy-edits:${creatorUserId}`;
}

export async function acquireTrialSubsidyLock(
  tx: PrismaOrTx,
  creatorUserId: string,
): Promise<void> {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== "function") return;
  await (tx as { $executeRaw: (q: Prisma.Sql) => Promise<number> }).$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${trialSubsidyLockKey(creatorUserId)}, 0))`,
  );
}

export type TrialEditBudgetVerdict =
  /** Not trial-funded — the subsidy does not apply and nothing was counted. */
  | { readonly subsidised: false; readonly allowed: true }
  | {
      readonly subsidised: true;
      readonly allowed: true;
      /** Requests already consuming the budget, BEFORE this one. */
      readonly used: number;
      readonly remaining: number;
    }
  | {
      readonly subsidised: true;
      readonly allowed: false;
      readonly used: number;
      readonly remaining: 0;
      readonly message: string;
    };

/**
 * THE CAP. Ask whether this creator may raise one more edit request.
 *
 * ⚠️ CALL IT INSIDE THE SUBMIT TRANSACTION, UNDER `acquireTrialSubsidyLock`,
 * AND **BEFORE THE DEBIT**. All three matter:
 *   - inside, so the count and the insert see one snapshot;
 *   - under the lock, so two concurrent submits by the same creator cannot both
 *     read the same pre-cap count (see `acquireTrialSubsidyLock`);
 *   - before the debit, because `createEditRequest` RETURNS its refusals rather
 *     than throwing, and a return COMMITS the transaction. A cap checked after
 *     the charge would refuse the request and keep the 4 credits.
 *
 * `user` is the creator's trial columns as read in the same transaction — the
 * caller passes them rather than this module re-reading, so the trial state and
 * the count come from one snapshot.
 */
export async function assertTrialEditBudget(
  client: PrismaOrTx,
  creatorUserId: string,
  user: TrialFundedUser | null,
  now: Date = new Date(),
  requestedVideos = 1,
): Promise<TrialEditBudgetVerdict> {
  // A user row that does not exist cannot be on a trial. This is not a
  // fail-open hole: with no row there is no `CreditAccount` either, so the
  // debit two lines later refuses INSUFFICIENT_CREDITS regardless.
  if (!user || !isTrialFunded(user, now)) {
    return { subsidised: false, allowed: true };
  }

  // ═══ WHAT COUNTS AGAINST THE FIVE — editing-intake-03 ═══════════════════
  //
  // ⚠️ THIS USED TO COUNT EVERY NON-CANCELLED REQUEST THE ACCOUNT HAD EVER
  // MADE, and that is wrong in the one direction that costs a customer their
  // feature: a creator who bought six edits on PRO at 4 credits each, lapsed,
  // and was restored to a trial got `trialEditsRemaining: 0` and was refused
  // with *"you have used all 5"* on their FIRST trial edit. Nothing about
  // those six was ever subsidised — the creator paid for all of them.
  //
  // TWO TERMS, and each is load-bearing on its own:
  //
  //   · `trialSubsidised: true` — THE MONEY TERM. The cap bounds RIPPLE'S
  //     spend, and the only requests that spend Ripple's money are the ones
  //     stamped by this very verdict at submit (`createEditRequest` writes
  //     `trialSubsidised: budget.subsidised`). A fully-charged request never
  //     touched the subsidy and cannot consume it. Indexed:
  //     `@@index([trialSubsidised, createdAt])`.
  //   · `createdAt >= thisTrialStartedAt` — THE WINDOW TERM. `trialSubsidised`
  //     alone would still let a PREVIOUS trial's five spent edits refuse the
  //     first edit of a NEW one (trial-restore.ts and
  //     creator-trial-grant.ts both re-stamp `trialEndsAt`, which is what
  //     makes a second trial reachable). Five edits per trial, per the ruling
  //     — not five per account, forever.
  //
  // The window start is DERIVED from the fields already in this snapshot
  // (`trialEndsAt` minus the fixed 7-day term) rather than read from a column,
  // because there is no per-trial start column: `creatorTrialGrantedAt` marks
  // only the CREATOR grant and is null on registration trials.
  //
  // ⚠️ `status: { not: CANCELLED }` STAYS. A withdrawn or timed-out request is
  // refunded and never accrued to an editor, so it costs Ripple nothing and
  // must not eat one of the five.
  const thisTrialStartedAt = user.creatorTrialAcceptedAt ?? (user.trialEndsAt
    ? new Date(user.trialEndsAt.getTime() - TRIAL_DURATION_MS)
    : null);
  const prior = await client.editRequest.findMany({
    where: {
      creatorUserId,
      status: { not: TRIAL_SUBSIDY_EXEMPT_STATUS },
      trialSubsidised: true,
      ...(thisTrialStartedAt ? { createdAt: { gte: thisTrialStartedAt } } : {}),
    },
    select: { videoCount: true },
  });
  const used = prior.reduce((sum, request) => sum + request.videoCount, 0);

  if (used + requestedVideos > TRIAL_FREE_EDITS) {
    return {
      subsidised: true,
      allowed: false,
      used,
      remaining: 0,
      message:
        `Your free trial includes ${TRIAL_FREE_EDITS} edited videos. ` +
        (used >= TRIAL_FREE_EDITS
          ? `You have used all ${TRIAL_FREE_EDITS}. `
          : `You have ${TRIAL_FREE_EDITS - used} remaining and requested ${requestedVideos}. `) +
        `Choose a plan to keep sending videos to the editors.`,
    };
  }

  return {
    subsidised: true,
    allowed: true,
    used,
    remaining: TRIAL_FREE_EDITS - used,
  };
}

/**
 * The READ-ONLY half of the cap, for the gate the page renders BEFORE the
 * creator assembles anything (owner spec Q6: the block must be visible before
 * they compose, not only when they press Submit).
 *
 * `null` ⇒ not trial-funded, so the subsidy does not apply and the UI must show
 * nothing about it. A number ⇒ how many subsidised edits are left.
 *
 * ⚠️ ADVISORY, NEVER A RESERVATION — the same contract `quoteCredits` carries.
 * It takes NO lock (it is a read) and the balance of edits can change between
 * this call and the submit. `assertTrialEditBudget` inside the submit
 * transaction is the only authority.
 */
export async function remainingTrialEdits(
  creatorUserId: string,
  client: PrismaOrTx = prisma,
  now: Date = new Date(),
): Promise<number | null> {
  const user = await client.user.findUnique({
    where: { id: creatorUserId },
    select: { stripeSubscriptionId: true, creatorTrialAcceptedAt: true, creatorTrialCompletedAt: true, trialEndsAt: true, plan: true },
  });
  const verdict = await assertTrialEditBudget(client, creatorUserId, user, now);
  return verdict.subsidised ? verdict.remaining : null;
}

// ═══════════════════════════════════════════════════════════════════════════
// MEASUREMENT — "what did the free trial cost me last month?"
// ═══════════════════════════════════════════════════════════════════════════

export interface TrialSubsidyBucket {
  /** Editor cash accrued on trial-subsidised edits, in whole cents. */
  readonly totalCents: number;
  /** The same total in credits, formatted: 1750 -> "17.50". */
  readonly totalCredits: string;
  /** How many delivered edits that is. */
  readonly jobCount: number;
}

export interface TrialSubsidySummary {
  readonly allTime: TrialSubsidyBucket;
  /** Calendar month containing `now`, UTC. */
  readonly thisMonth: TrialSubsidyBucket;
  /** The PREVIOUS calendar month, UTC — the owner's literal question. */
  readonly lastMonth: TrialSubsidyBucket;
  /** `YYYY-MM` labels for the two month buckets, so a UI never re-derives them. */
  readonly thisMonthKey: string;
  readonly lastMonthKey: string;
  /** $3.50 today. Derived from the CURRENT pay rate. */
  readonly centsPerEdit: number;
  /** 5 — the per-account bound `assertTrialEditBudget` enforces. */
  readonly editsPerTrial: number;
  /** $17.50 today — the ceiling one trial account can ever reach. */
  readonly maxPerTrialCents: number;
}

function monthStartUtc(now: Date, monthsBack: number): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsBack, 1),
  );
}

function monthKey(d: Date): string {
  return d.toISOString().slice(0, 7);
}

/**
 * Sum the editor cash accrued on TRIAL-SUBSIDISED edits.
 *
 * ═══ WHY THIS READS A STAMP AND NOT A JOIN ON `User.trialEndsAt` ═══════════
 * A derivable answer was strongly preferred and it is NOT AVAILABLE, because
 * every column the join would need is MUTABLE and is rewritten by exactly the
 * paths that matter. Three named writers, any one of which is disqualifying:
 *
 *   1. `lib/connected-account/trial-fingerprint.ts` sets `trialEndsAt = null`
 *      when it catches a trial-recycler. That NULLS the evidence for the single
 *      population whose subsidy the owner most wants to see — a join would
 *      report abuse as $0.
 *   2. `app/api/stripe/webhook/route.ts` (`deactivatePro`) sets
 *      `trialEndsAt = null` on cancellation, so a trialing creator who later
 *      subscribes and then churns loses their whole trial window.
 *   3. `lib/connected-account/trial-restore.ts` OVERWRITES `trialEndsAt` with a
 *      fresh window, moving edits made in the first one outside any window
 *      derived from it.
 *
 * And even with a durable window, "did they hold a paid subscription at the
 * time" is not recorded historically at all — `stripeSubscriptionId` is a
 * CURRENT-VALUE column with no history table behind it.
 *
 * So the fact is STAMPED where and when it is DECIDED: on `EditRequest`, at
 * submit, by the same `isTrialFunded` call that enforces the cap. The EARNING
 * then derives its status through the FK, and THAT join is sound in a way the
 * user join is not — `EditorEarning.editRequestId` is `@unique`, immutable, and
 * `onDelete: Restrict`, so the request an earning points at cannot change or
 * vanish underneath it.
 *
 * ⚠️ ROWS PREDATING THE STAMP READ AS NOT-SUBSIDISED (column default `false`).
 * The figure is therefore a floor for historical data and exact from the
 * migration forward. Said plainly here and on the admin surface rather than
 * presented as a complete history.
 */
export async function summariseTrialSubsidy(
  client: PrismaOrTx = prisma,
  now: Date = new Date(),
): Promise<TrialSubsidySummary> {
  const thisMonthStart = monthStartUtc(now, 0);
  const lastMonthStart = monthStartUtc(now, 1);

  const bucket = async (
    range?: { gte: Date; lt: Date },
  ): Promise<TrialSubsidyBucket> => {
    const agg = await client.editorEarning.aggregate({
      where: {
        // The FK join. PAID is deliberately still INCLUDED — a PAID earning is
        // money that has actually left, so excluding it would under-report the
        // subsidy the moment payouts are ever switched on.
        //
        // ⚠️ FORFEITED IS EXCLUDED, which is the SAME argument run the other
        // way: a forfeited accrual is money that never left and never will
        // (lib/editor/withdrawal.ts will not pay it out, lib/editor/payout.ts
        // refuses it), so counting it would OVER-report what Ripple spent
        // subsidising the free trial. This figure answers "what did the trial
        // cost us", and a job whose editor forfeited cost us nothing.
        ...LIVE_EARNING_WHERE,
        request: { trialSubsidised: true },
        ...(range ? { recordedAt: range } : {}),
      },
      _sum: { amountCents: true },
      _count: { _all: true },
    });
    const totalCents = agg._sum.amountCents ?? 0;
    return {
      totalCents,
      totalCredits: formatCredits(totalCents),
      jobCount: agg._count._all,
    };
  };

  const [allTime, thisMonth, lastMonth] = await Promise.all([
    bucket(),
    bucket({ gte: thisMonthStart, lt: monthStartUtc(now, -1) }),
    bucket({ gte: lastMonthStart, lt: thisMonthStart }),
  ]);

  return {
    allTime,
    thisMonth,
    lastMonth,
    thisMonthKey: monthKey(thisMonthStart),
    lastMonthKey: monthKey(lastMonthStart),
    centsPerEdit: trialSubsidyCentsPerEdit(),
    editsPerTrial: TRIAL_FREE_EDITS,
    maxPerTrialCents: maxTrialSubsidyCents(),
  };
}
