/**
 * Hyper Credits — `refundCredits`, the PERMANENT-FAILURE give-back.
 *
 * Owner spec Q3: "Debit at schedule, refund on failure". This is the refund half,
 * and the spec doc names it "the hard part" for good reason: a refund MINTS
 * credits, so every weakness here is a way for a user to get free work.
 *
 * ─── TWO INDEPENDENT GUARDS, because either alone is defeatable ────────────
 *   1. IDEMPOTENCY KEY (@unique). Stops a redelivered event / retried job that
 *      re-derives the SAME key.
 *   2. THE PER-REFERENCE BOUND. Σ REFUND for a (refType, refId) can never exceed
 *      Σ |DEBIT| for that SAME reference.
 *
 * Guard 2 is not redundant. The realistic failure is a worker that regenerates
 * its key — a new attempt id, a restarted job, a redeployed queue — which slips
 * past key-based dedupe entirely while looking completely correct. The bound is
 * what makes double-refunding impossible rather than merely unlikely, and it is
 * computed from the LEDGER ITSELF (an aggregate over the reference) rather than
 * from a mutable "refunded" flag that could drift.
 *
 * ─── WHO decides a failure is PERMANENT ───────────────────────────────────
 * NOT this module. It refunds what it is told to refund, bounded by the charge.
 * "Permanently failed" (as distinct from a transient failure that will
 * auto-retry) is the publish pipeline's judgement, and the spec doc flags it as
 * still needing a precise definition:
 *
 *   ⚠️ OPEN QUESTION for the owner (docs/plans/ripple-v2-spec-decisions.md, Q3):
 *   are USER-CAUSED permanent failures refundable? A revoked OAuth token, a
 *   deleted connected account, or a video the platform rejects for content are
 *   all permanent, but they are the user's doing, and we did the work. This
 *   module deliberately takes NO position — the caller decides whether to call
 *   it — so that answering the question later needs no change here.
 *
 * ─── WORKER BOUNDARY ─────────────────────────────────────────────────────
 * The WORKER is what observes a permanent failure, so this file (like all of
 * lib/credits) must stay importable from a plain Node process: Prisma only, no
 * next/*, no next-auth, no lib/alerts. Enforced by __tests__/boundary.test.ts.
 */
import { prisma } from "@/lib/prisma";
import {
  IdempotencyPayloadMismatchError,
  InvalidCreditEntryError,
  RefundExceedsChargeError,
} from "./errors";
import { postCreditEntryInTx } from "./ledger";
import { refundPlanAmountCredits } from "./plan-balance";
import { isHalfCreditMultiple } from "./rates";
import { acquireCreditAccountLock, CREDIT_TX_OPTIONS, type PrismaTx } from "./tx";

/** A legacy refund cannot release funds owned by another publishing transport.
 * Throw so callers that also change post state roll their transaction back. */
export class ScheduledPostRefundRefusal extends Error {
  readonly name = "ScheduledPostRefundRefusal";
  constructor(readonly reason: "TRANSPORT_OWNED" | "OWNER_MISMATCH") {
    super(reason === "TRANSPORT_OWNED"
      ? "Scheduled post refund requires its publishing transport's verified cancellation."
      : "Scheduled post refund owner does not match the credit account.");
  }
}

export interface RefundCreditsInput {
  userId: string;
  /** The reference the original DEBIT was posted against. The refund bound is
   *  computed over this exact pair, so BOTH must match the debit. */
  refType: string;
  refId: string;
  idempotencyKey: string;
  /** Omit to refund the ENTIRE still-refundable remainder for the reference
   *  (the normal permanent-failure case). Supply for a partial refund. */
  credits?: number;
  cycleKey?: string | null;
  memo?: string | null;
}

export type RefundCreditsResult =
  | {
      ok: true;
      duplicate: boolean;
      refundedCredits: number;
      balanceCredits: number;
      entryId: string;
    }
  | {
      ok: false;
      /** Nothing remains refundable for this reference: it was never charged, or
       *  it has already been fully refunded. Deliberately NOT an exception — a
       *  worker seeing repeated permanent failures for the same reference must
       *  not crash. */
      reason: "NOTHING_TO_REFUND";
      chargedCredits: number;
      alreadyRefundedCredits: number;
      balanceCredits: number;
      message: string;
    };

/**
 * How many credits remain refundable for one reference, derived from the ledger.
 *
 * Exported because the scheduling/worker layer legitimately needs to ask "is
 * there anything to give back" without attempting a write.
 */
export async function refundableCredits(
  tx: PrismaTx,
  creditAccountId: string,
  refType: string,
  refId: string,
): Promise<{ chargedCredits: number; alreadyRefundedCredits: number; refundableCredits: number }> {
  const [debitAgg, refundAgg] = await Promise.all([
    tx.creditLedgerEntry.aggregate({
      where: { creditAccountId, refType, refId, type: "DEBIT" },
      _sum: { amountCredits: true },
    }),
    tx.creditLedgerEntry.aggregate({
      where: { creditAccountId, refType, refId, type: "REFUND" },
      _sum: { amountCredits: true },
    }),
  ]);

  // DEBIT amounts are negative; REFUND amounts positive. `.toNumber()`: both
  // `_sum.amountCredits` are `Prisma.Decimal | null` (the column is `Decimal`
  // since 2026-08-12's per-platform pricing).
  const chargedCredits = -(debitAgg._sum.amountCredits?.toNumber() ?? 0);
  const alreadyRefundedCredits = refundAgg._sum.amountCredits?.toNumber() ?? 0;
  return {
    chargedCredits,
    alreadyRefundedCredits,
    // Never negative, even if history is somehow inconsistent.
    refundableCredits: Math.max(0, chargedCredits - alreadyRefundedCredits),
  };
}

/** Refund inside a caller-owned transaction. */
export async function refundCreditsInTx(
  tx: PrismaTx,
  input: RefundCreditsInput,
): Promise<RefundCreditsResult> {
  if (
    input.credits != null &&
    (!isHalfCreditMultiple(input.credits) || input.credits <= 0)
  ) {
    // A PARTIAL refund of a fractional PREMIUM_POST debit (e.g. giving back
    // 1 of 3 platforms on a 1.5-credit charge) is itself a half-credit
    // amount since 2026-08-12 — not necessarily a whole number.
    throw new InvalidCreditEntryError(
      `refund credits must be a positive multiple of 0.5 when supplied, got ${input.credits}`,
    );
  }

  let account = await tx.creditAccount.findUnique({ where: { userId: input.userId } });
  /**
   * NO ACCOUNT ⇒ NOTHING TO REFUND, returned as a typed result rather than
   * thrown.
   *
   * This is deliberately plan-AGNOSTIC and is what keeps refunds safe for a
   * LITE user (owner spec Q8): the WORKER observes a permanent publish failure
   * and calls this without necessarily knowing the user's tier, and a LITE user
   * legitimately has no CreditAccount at all. Throwing here would crash the
   * worker's failure handler on every LITE failure. The LEDGER is the authority:
   * no debit ⇒ no refund, whatever the plan. That makes a plan argument
   * unnecessary here, and one fewer thing a caller can get wrong.
   */
  if (!account) {
    return {
      ok: false,
      reason: "NOTHING_TO_REFUND",
      chargedCredits: 0,
      alreadyRefundedCredits: 0,
      balanceCredits: 0,
      message:
        `no credit account for userId ${input.userId} — nothing was ever charged, so there is ` +
        `nothing to refund (this is the normal, expected result for a user on a plan that is ` +
        `not credit-metered)`,
    };
  }

  // Serialize BEFORE reading the refundable bound, including distinct keys.
  // Authorization holds Post -> credit and commits its transport under this
  // same lock. At READ COMMITTED a fresh plain Post read below observes that
  // commit without introducing the reverse credit -> Post row-lock order.
  await acquireCreditAccountLock(tx, account.id);
  account = await tx.creditAccount.findUniqueOrThrow({ where: { id: account.id } });

  // Guard 1: an exact replay is acked before transport eligibility, so a redelivered
  // event can never refund twice.
  const existing = await tx.creditLedgerEntry.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing && existing.creditAccountId === account.id) {
    // ⚠️ THE PAYLOAD MUST MATCH BEFORE THIS ACKS — the same rule
    // `assertIdempotencyPayloadMatches` (lib/credits/ledger.ts) states and
    // `debitCreditsInTx` (lib/credits/debit.ts) enforces on its own early ack.
    // Refund was the ONE money path that acked without looking: this branch
    // used to return `{ok:true, duplicate:true, refundedCredits: <whatever
    // that entry holds>}` for ANY entry carrying the key on this account.
    //
    // MEASURED, two ways: refunding 0.5 then replaying the key asking for 2
    // returned `refundedCredits: 0.5`; and an admin ADJUSTMENT of +3 posted
    // under a key was acked as `refundedCredits: 3` by a `refundCredits` call
    // for an unrelated reference. The LEDGER was unharmed both times (guard 2,
    // the per-reference bound, still holds) — but that number is what
    // `lib/review-link/cancel.ts` and `lib/editor/requests.ts` tell the creator
    // came back, so a wrong number here is a wrong number on their screen.
    //
    // A DIFFERENT payload is not a retry, so it fails CLOSED with the same
    // error the debit path raises. `memo` and `cycleKey` are deliberately NOT
    // compared: neither moves money and both legitimately differ between the
    // call that posted and a later retry.
    //
    // ⛳ `credits` IS ONLY COMPARED WHEN THE CALLER NAMED ONE. Omitting it
    // means "refund the whole still-refundable remainder", and on a replay that
    // remainder is 0 precisely BECAUSE the first call succeeded — so there is
    // no honest number to compare against, and the type/reference triple is
    // what identifies the retry.
    const replayed: [string, unknown, unknown][] = [
      ["type", existing.type, "REFUND"],
      ["refType", existing.refType ?? null, input.refType],
      ["refId", existing.refId ?? null, input.refId],
      ...(input.credits != null
        ? ([
            // `.toNumber()`: `existing.amountCredits` is a `Prisma.Decimal`
            // (2026-08-12) and would never be `===` a plain number.
            ["amountCredits", existing.amountCredits.toNumber(), input.credits],
          ] as [string, unknown, unknown][])
        : []),
    ];
    for (const [field, was, now] of replayed) {
      if (was !== now) {
        throw new IdempotencyPayloadMismatchError(input.idempotencyKey, field, was, now);
      }
    }
    return {
      ok: true,
      duplicate: true,
      // `.toNumber()`: both are `Prisma.Decimal` (2026-08-12).
      refundedCredits: existing.amountCredits.toNumber(),
      balanceCredits: account.balanceCredits.toNumber(),
      entryId: existing.id,
    };
  }

  if (input.refType === "SCHEDULED_POST") {
    const post = await tx.scheduledPost.findUnique({
      where: { id: input.refId },
      select: { userId: true, publishTransport: true },
    });
    if (post && post.userId !== input.userId) {
      throw new ScheduledPostRefundRefusal("OWNER_MISMATCH");
    }
    if (post && post.publishTransport != null) {
      throw new ScheduledPostRefundRefusal("TRANSPORT_OWNED");
    }
    // Deleted legacy posts retain their ledger refund contract. Swello's
    // operation FK restricts deletion of posts with authorized operations.
  }

  // Guard 2: the per-reference bound, derived from the locked ledger.
  const bound = await refundableCredits(tx, account.id, input.refType, input.refId);

  if (bound.refundableCredits === 0) {
    return {
      ok: false,
      reason: "NOTHING_TO_REFUND",
      chargedCredits: bound.chargedCredits,
      alreadyRefundedCredits: bound.alreadyRefundedCredits,
      balanceCredits: account.balanceCredits.toNumber(),
      message:
        bound.chargedCredits === 0
          ? `nothing was ever charged for ${input.refType}/${input.refId}`
          : `${input.refType}/${input.refId} is already fully refunded ` +
            `(${bound.alreadyRefundedCredits} of ${bound.chargedCredits})`,
    };
  }

  const requested = input.credits ?? bound.refundableCredits;
  if (requested > bound.refundableCredits) {
    throw new RefundExceedsChargeError(
      input.refType,
      input.refId,
      bound.refundableCredits,
      requested,
    );
  }

  const [debitRows, refundRows] = await Promise.all([
    tx.creditLedgerEntry.findMany({
      where: { creditAccountId: account.id, refType: input.refType, refId: input.refId, type: "DEBIT" },
    }),
    tx.creditLedgerEntry.findMany({
      where: { creditAccountId: account.id, refType: input.refType, refId: input.refId, type: "REFUND" },
    }),
  ]);
  const planCharged = debitRows.reduce(
    (sum, row) => sum + Math.max(0, -(row.planAmountCredits?.toNumber() ?? 0)),
    0,
  );
  const planAlreadyRefunded = refundRows.reduce(
    (sum, row) => sum + Math.max(0, row.planAmountCredits?.toNumber() ?? 0),
    0,
  );
  const planAmountCredits = refundPlanAmountCredits({
    requestedCredits: requested,
    refundableCredits: bound.refundableCredits,
    planRefundableCredits: Math.max(0, planCharged - planAlreadyRefunded),
  });

  const posted = await postCreditEntryInTx(tx, {
    creditAccountId: account.id,
    type: "REFUND",
    amountCredits: requested,
    cycleKey: input.cycleKey ?? account.currentCycleKey,
    refType: input.refType,
    refId: input.refId,
    idempotencyKey: input.idempotencyKey,
    memo: input.memo ?? null,
    planAmountCredits,
  });

  // A failed job may report back after its owner stepped down to Lite. Refund
  // the original charge for audit, then expire its restored plan slice in the
  // same transaction. Purchased slices remain in the balance.
  let balanceAfter = posted.account.balanceCredits.toNumber();
  if (planAmountCredits > 0) {
    const { resetPlanCreditsForLiteInTx } = await import("./lite-reset");
    balanceAfter = (await resetPlanCreditsForLiteInTx(tx, input.userId)).balanceCredits;
  }

  return {
    ok: true,
    duplicate: posted.duplicate,
    refundedCredits: requested,
    balanceCredits: balanceAfter,
    entryId: posted.entry.id,
  };
}

/**
 * Stand-alone entrypoint: opens its own interactive transaction.
 *
 * NOTE: the kill switch is deliberately NOT consulted. A refund moves value BACK
 * to the user; blocking it during our own billing incident would only punish the
 * user for our problem. See lib/credits/kill-switch.ts.
 */
export async function refundCredits(input: RefundCreditsInput): Promise<RefundCreditsResult> {
  return prisma.$transaction(async (tx) => refundCreditsInTx(tx, input), CREDIT_TX_OPTIONS);
}
