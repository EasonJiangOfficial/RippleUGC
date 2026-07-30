/**
 * Hyper Credits — the monthly cycle: `grantCycleCredits` and
 * `expireCycleCredits`.
 *
 * Owner spec Q2: "Monthly allotment + top-ups, unused expire". Each plan grants
 * N credits per billing cycle; top-ups are purchasable at any time; UNUSED
 * CREDITS EXPIRE AT CYCLE END with no rollover.
 *
 * ─── Both are CRON-DRIVEN, so both must be idempotent per (user, cycle) ────
 * A monthly cron is the single most retried thing in any billing system: it gets
 * redelivered, it overlaps itself, it is re-run by hand after an incident. So
 * idempotency here is STRUCTURAL, not a matter of the caller picking a good key:
 *
 *   CreditCycleEvent has UNIQUE (creditAccountId, cycleKey, kind)
 *
 * Both functions consult that row FIRST and write it in the SAME transaction as
 * the ledger entry. A caller that invents a brand-new idempotency key on every
 * attempt STILL cannot double-grant or double-expire.
 *
 * ─── Why CreditCycleEvent exists at all (it is NOT redundant) ─────────────
 * Because expiry of an ALREADY-ZERO balance posts NO ledger entry — a zero-amount
 * entry is never appended. Without a separate durable record, a retried
 * `expireCycleCredits("2026-07")` would find no evidence it had ever run; and if
 * 2026-08 had meanwhile been granted, that retry would cheerfully sweep
 * 2026-08's fresh balance under 2026-07's name. The event row closes that hole.
 * This is the same reason EscrowReservationReleaseEvent exists (a release writes
 * no ledger row to dedupe against either). There is a test named for exactly
 * this scenario.
 *
 * ─── The cycleKey belongs to the CALLER ───────────────────────────────────
 * `cycleKey` is opaque here (e.g. "2026-07"). The caller MUST derive it from the
 * billing period, never from wall-clock "now": a cron that fires late, or is
 * re-run the next day, must still name the cycle it is closing. Deriving it from
 * `new Date()` inside a late run is how you expire the wrong month.
 *
 * ─── OWNER-VISIBLE CONSEQUENCE OF "NO ROLLOVER" ──────────────────────────
 * A single per-cycle balance (no dated buckets, no oldest-first consumption) is
 * only sufficient BECAUSE nothing rolls over. Two things follow, both flagged in
 * docs/plans/ripple-v2-spec-decisions.md and neither addressed here:
 *   - adding rollover later WILL need a schema change (dated buckets);
 *   - expiry invites end-of-cycle dumping — a burst of posting right before
 *     reset. No cap or smoothing rule is implemented; that is a product
 *     decision, not an engine one.
 *
 * TOP-UPS: purchased credits are a TOPUP entry, posted by whatever handles the
 * payment (a Stripe webhook, out of this unit's scope). They are NOT granted
 * here, and they are NOT limited to one per cycle — which is precisely why the
 * per-cycle uniqueness lives on CreditCycleEvent rather than on a
 * (account, type, cycle) constraint over the ledger.
 */
import type { Plan } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getOrCreateCreditAccountInTx } from "./account";
import { isCreditMeteredPlan, monthlyCreditAllotment } from "./plans";
import { InvalidCreditEntryError } from "./errors";
import { postCreditEntryInTx } from "./ledger";
import { CREDIT_TX_OPTIONS, type PrismaTx } from "./tx";

export interface GrantCycleCreditsInput {
  userId: string;
  /**
   * The user's **EFFECTIVE** plan. Checked FIRST: a plan that is not
   * credit-metered (LITE, FREE, ADMIN, ULTRA) is SKIPPED entirely — no account
   * row, no ledger entry, no cycle event. See the `skipped` result and
   * lib/credits/plans.ts.
   */
  plan: Plan;
  /** The billing period this allotment belongs to, e.g. "2026-07". Derive from
   *  the billing period, NOT from wall-clock now. */
  cycleKey: string;
  /**
   * OPERATOR OVERRIDE ONLY. Omit for the normal monthly run, which derives the
   * allotment from the plan (owner spec Q7: PRO 100, MAX 500). Supplying this
   * bypasses the owner's table, so it is for one-off manual grants only — it
   * does NOT bypass the not-credit-metered skip above.
   */
  credits?: number;
  /** Defaults to a deterministic per-(account, cycle) key. Supplying your own is
   *  supported but buys nothing: the structural guard is the one that matters. */
  idempotencyKey?: string;
  memo?: string | null;
}

export type GrantCycleCreditsResult =
  /**
   * The plan is not credit-metered, so NOTHING happened — deliberately not even
   * a zero-credit grant. Creating a CreditAccount with a permanent 0 balance for
   * a LITE user would be a trap: it looks like a legitimate metered account, and
   * the first future code path that debits it would block that user forever.
   * Absence of a row is unambiguous. LITE gets an account only if it upgrades.
   */
  | {
      skipped: true;
      reason: "NOT_CREDIT_METERED";
      plan: Plan;
      duplicate: false;
      grantedCredits: 0;
      balanceCredits: 0;
      creditAccountId: null;
    }
  | {
      skipped: false;
      /** true when this (user, cycle) had ALREADY been granted — nothing changed. */
      duplicate: boolean;
      /** Credits granted by the ORIGINAL grant (not by this call, if duplicate). */
      grantedCredits: number;
      balanceCredits: number;
      creditAccountId: string;
    };

function assertCycleKey(cycleKey: string): void {
  if (typeof cycleKey !== "string" || cycleKey.trim() === "") {
    throw new InvalidCreditEntryError("cycleKey is required and must be a non-empty string");
  }
}

export async function grantCycleCreditsInTx(
  tx: PrismaTx,
  input: GrantCycleCreditsInput,
): Promise<GrantCycleCreditsResult> {
  assertCycleKey(input.cycleKey);

  // ══════════════════════════════════════════════════════════════════════════
  // NOT CREDIT-METERED — FIRST, before the account is even looked up, so a
  // LITE user never acquires a CreditAccount as a side effect of the monthly
  // cron. Owner spec Q8.
  // ══════════════════════════════════════════════════════════════════════════
  if (!isCreditMeteredPlan(input.plan)) {
    return {
      skipped: true,
      reason: "NOT_CREDIT_METERED",
      plan: input.plan,
      duplicate: false,
      grantedCredits: 0,
      balanceCredits: 0,
      creditAccountId: null,
    };
  }

  // Derived from the owner's table unless an operator overrode it. Non-null here
  // because isCreditMeteredPlan already narrowed the plan.
  const credits = input.credits ?? monthlyCreditAllotment(input.plan)!;
  if (!Number.isInteger(credits) || credits <= 0) {
    throw new InvalidCreditEntryError(
      `a cycle grant must be a positive integer number of credits, got ${credits}`,
    );
  }

  const account = await getOrCreateCreditAccountInTx(tx, input.userId);

  // THE STRUCTURAL GUARD, checked first and enforced by a UNIQUE index.
  const already = await tx.creditCycleEvent.findUnique({
    where: {
      creditAccountId_cycleKey_kind: {
        creditAccountId: account.id,
        cycleKey: input.cycleKey,
        kind: "GRANT",
      },
    },
  });
  if (already) {
    return {
      skipped: false,
      duplicate: true,
      grantedCredits: already.creditsApplied,
      balanceCredits: account.balanceCredits,
      creditAccountId: account.id,
    };
  }

  const idempotencyKey =
    input.idempotencyKey ?? `credit-grant:${account.id}:${input.cycleKey}`;

  const posted = await postCreditEntryInTx(tx, {
    creditAccountId: account.id,
    type: "GRANT",
    amountCredits: credits,
    cycleKey: input.cycleKey,
    refType: "CYCLE",
    refId: input.cycleKey,
    idempotencyKey,
    memo: input.memo ?? null,
    // Record which cycle the balance is now on, in the same CAS write.
    setCurrentCycleKey: input.cycleKey,
  });

  // Written in the SAME transaction as the ledger entry: the event and the
  // credits are all-or-nothing.
  await tx.creditCycleEvent.create({
    data: {
      creditAccountId: account.id,
      userId: account.userId,
      cycleKey: input.cycleKey,
      kind: "GRANT",
      creditsApplied: credits,
      ledgerEntryId: posted.entry.id,
      idempotencyKey,
    },
  });

  return {
    skipped: false,
    duplicate: false,
    grantedCredits: credits,
    balanceCredits: posted.account.balanceCredits,
    creditAccountId: account.id,
  };
}

/** Stand-alone entrypoint. Deliberately NOT gated by the kill switch — a grant
 *  moves value TO the user. */
export async function grantCycleCredits(
  input: GrantCycleCreditsInput,
): Promise<GrantCycleCreditsResult> {
  return prisma.$transaction(async (tx) => grantCycleCreditsInTx(tx, input), CREDIT_TX_OPTIONS);
}

/**
 * NOTE: expiry takes NO plan, deliberately. It is driven entirely by whether a
 * CreditAccount exists — which is the correct behaviour for the DOWNGRADE case:
 * a user who drops PRO -> LITE mid-cycle still has an account with a real
 * balance, and that balance must still expire at cycle end. Gating expiry on
 * "is currently metered" would leave a stranded balance sitting on a LITE
 * account forever. A user who never had an account is a cheap no-op.
 */
export interface ExpireCycleCreditsInput {
  userId: string;
  /** The cycle being CLOSED. Derive from the billing period, not from now. */
  cycleKey: string;
  idempotencyKey?: string;
  memo?: string | null;
}

export interface ExpireCycleCreditsResult {
  /** true when this (user, cycle) had ALREADY been expired — nothing changed. */
  duplicate: boolean;
  /** Credits swept by the ORIGINAL expiry. MAY be 0 (an empty balance). */
  expiredCredits: number;
  balanceCredits: number;
  creditAccountId: string;
}

export async function expireCycleCreditsInTx(
  tx: PrismaTx,
  input: ExpireCycleCreditsInput,
): Promise<ExpireCycleCreditsResult> {
  assertCycleKey(input.cycleKey);

  // A user who never had an account has nothing to expire. Do NOT create one —
  // expiry must not provision accounts as a side effect of a monthly sweep.
  const account = await tx.creditAccount.findUnique({ where: { userId: input.userId } });
  if (!account) {
    return { duplicate: false, expiredCredits: 0, balanceCredits: 0, creditAccountId: "" };
  }

  const already = await tx.creditCycleEvent.findUnique({
    where: {
      creditAccountId_cycleKey_kind: {
        creditAccountId: account.id,
        cycleKey: input.cycleKey,
        kind: "EXPIRY",
      },
    },
  });
  if (already) {
    return {
      duplicate: true,
      expiredCredits: already.creditsApplied,
      balanceCredits: account.balanceCredits,
      creditAccountId: account.id,
    };
  }

  const idempotencyKey =
    input.idempotencyKey ?? `credit-expire:${account.id}:${input.cycleKey}`;
  const toExpire = account.balanceCredits;

  let ledgerEntryId: string | null = null;
  let balanceAfter = account.balanceCredits;

  if (toExpire > 0) {
    // Expiry is a REAL NEGATIVE LEDGER ENTRY, never a direct write to
    // balanceCredits. That is what keeps the cached balance derivable from the
    // entry sum across cycle boundaries — see lib/credits/ledger.ts's header.
    const posted = await postCreditEntryInTx(tx, {
      creditAccountId: account.id,
      type: "EXPIRY",
      amountCredits: -toExpire,
      cycleKey: input.cycleKey,
      refType: "CYCLE",
      refId: input.cycleKey,
      idempotencyKey,
      memo: input.memo ?? `end-of-cycle expiry (${input.cycleKey}); unused credits do not roll over`,
    });
    ledgerEntryId = posted.entry.id;
    balanceAfter = posted.account.balanceCredits;
  }

  // ALWAYS written, even when toExpire === 0 and no ledger entry was posted.
  // This zero-credit row is the entire reason this table exists: it is the
  // durable evidence that stops a LATE retry of this cycle's expiry from
  // sweeping the NEXT cycle's fresh grant.
  await tx.creditCycleEvent.create({
    data: {
      creditAccountId: account.id,
      userId: account.userId,
      cycleKey: input.cycleKey,
      kind: "EXPIRY",
      creditsApplied: toExpire,
      ledgerEntryId,
      idempotencyKey,
    },
  });

  return {
    duplicate: false,
    expiredCredits: toExpire,
    balanceCredits: balanceAfter,
    creditAccountId: account.id,
  };
}

/** Stand-alone entrypoint. */
export async function expireCycleCredits(
  input: ExpireCycleCreditsInput,
): Promise<ExpireCycleCreditsResult> {
  return prisma.$transaction(async (tx) => expireCycleCreditsInTx(tx, input), CREDIT_TX_OPTIONS);
}
