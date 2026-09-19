/**
 * Hyper Credits — the monthly cycle: `grantCycleCredits`, unused-plan expiry,
 * plus the OPERATOR-ONLY `expireCycleCredits` capability.
 *
 * ═══ CREDITS ROLL OVER. NOTHING EXPIRES AT A CYCLE BOUNDARY. ══════════════
 * ⚠️ 2026-07-31 — THIS REVERSES OWNER SPEC Q2. Q2 read "Monthly allotment +
 * top-ups, unused expire", and this engine used to sweep the balance to zero at
 * every boundary. The owner changed their mind, verbatim: "I change my mind" —
 * credits ROLL OVER. The new rule, in full:
 *
 *   - at a cycle boundary the driver GRANTS the new monthly allowance and
 *     EXPIRES NOTHING. The balance ACCUMULATES, without limit;
 *   - PURCHASED credits (TOPUP) roll over too. The owner was explicit about
 *     this: there is no distinction between granted and purchased credits at a
 *     boundary, because neither is touched;
 *   - a balance therefore survives a downgrade, a lapse to FREE, and a later
 *     resubscribe. It is only ever reduced by DEBIT (spending) or by an
 *     operator invoking the expiry capability below.
 *
 * There is NO rollover cap and NO inactivity expiry. That is deliberate and
 * owner-directed, not an oversight — see `lib/credits/cycle-driver.ts`'s header
 * for where a cap would slot in if one is ever asked for.
 *
 * ⚠️ DO NOT "RESTORE" CYCLE-END EXPIRY. If you are reading this because a stale
 * comment or an old spec line says credits expire, the spec line is the stale
 * one. `lib/credits/__tests__/cycle-driver.test.ts` asserts rollover as a
 * POSITIVE, named property ("A BOUNDARY RUN EXPIRES NOTHING"); re-adding a sweep
 * to the boundary path fails those tests by design.
 *
 * ─── `expireCycleCredits` IS A CAPABILITY, NOT A POLICY ───────────────────
 * The function below still exists and still works, because "zero this account's
 * balance" is a legitimate ADMIN/SUPPORT action — fraud, a chargeback, a refund
 * to cash, an account closure. What changed is that NOTHING CALLS IT
 * AUTOMATICALLY. It has no caller in `lib/`, `app/` or `worker/`; it is invoked
 * by an operator (script or future admin route) who names the scope explicitly.
 * Expiry-as-a-capability and expiry-as-cycle-policy are different things, and
 * only the second was reversed.
 *
 * ─── The GRANT is CRON-DRIVEN, so it must be idempotent per (user, cycle) ──
 * A monthly cron is the single most retried thing in any billing system: it gets
 * redelivered, it overlaps itself, it is re-run by hand after an incident. So
 * idempotency here is STRUCTURAL, not a matter of the caller picking a good key:
 *
 *   CreditCycleEvent has UNIQUE (creditAccountId, cycleKey, kind)
 *
 * Both functions consult that row FIRST and write it in the SAME transaction as
 * the ledger entry. A caller that invents a brand-new idempotency key on every
 * attempt STILL cannot double-grant or double-expire. REMOVING EXPIRY FROM THE
 * BOUNDARY DOES NOT WEAKEN THIS — the GRANT half needs the guard just as much,
 * and under rollover a double-grant is strictly worse than it used to be: there
 * is no end-of-cycle sweep left to wash the extra credits away, so a duplicate
 * allotment is now PERMANENT free money.
 *
 * ─── Why CreditCycleEvent exists at all (it is NOT redundant) ─────────────
 * Because expiry of an ALREADY-ZERO balance posts NO ledger entry — a zero-amount
 * entry is never appended. Without a separate durable record, a retried
 * `expireCycleCredits("2026-07")` would find no evidence it had ever run; and if
 * 2026-08 had meanwhile been granted, that retry would cheerfully sweep
 * 2026-08's fresh balance under 2026-07's name. The event row closes that hole.
 * That hazard is no longer reachable from the cron (the cron never expires), but
 * it is still live for the operator capability, where a re-run script is exactly
 * as likely. This is the same reason EscrowReservationReleaseEvent exists (a
 * release writes no ledger row to dedupe against either). There is a test named
 * for exactly this scenario.
 *
 * ─── The cycleKey belongs to the CALLER ───────────────────────────────────
 * `cycleKey` is opaque here (e.g. "2026-07"). The caller MUST derive it from the
 * billing period, never from wall-clock "now": a cron that fires late, or is
 * re-run the next day, must still name the cycle it is granting. Deriving it
 * from `new Date()` inside a late run mints a second allotment for a period that
 * has not ended — and under rollover that overpayment never washes out.
 *
 * ─── WHY A SINGLE BUCKET IS STILL ENOUGH UNDER ROLLOVER ──────────────────
 * Dated buckets (oldest-first consumption) are needed only when credits have
 * DIFFERENT lifetimes — i.e. when something expires. Nothing does. So the single
 * `balanceCredits` bucket stays correct, and the reconciliation invariant stays
 * a single unscoped sum (lib/credits/ledger.ts). ⚠️ THE CONVERSE IS THE WARNING:
 * the moment anyone adds a rollover cap or an inactivity expiry, they need to
 * decide WHICH credits die first, and that IS the dated-bucket schema change.
 *
 * TOP-UPS: purchased credits are a TOPUP entry, posted by whatever handles the
 * payment (a Stripe webhook, out of this unit's scope). They are NOT granted
 * here, and they are NOT limited to one per cycle — which is precisely why the
 * per-cycle uniqueness lives on CreditCycleEvent rather than on a
 * (account, type, cycle) constraint over the ledger. They roll over exactly like
 * granted credits; `lifetimeGrantedCredits` still rolls up GRANT + TOPUP
 * together (ledger.ts:75) and that is unchanged.
 */
import type { Plan } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getOrCreateCreditAccountInTx } from "./account";
import { isCreditMeteredPlan, monthlyCreditAllotment } from "./plans";
import { InvalidCreditEntryError } from "./errors";
import { postCreditEntryInTx } from "./ledger";
import { isHalfCreditMultiple } from "./rates";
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
  //
  // ⚠️ NOT NECESSARILY A WHOLE NUMBER SINCE RATE TABLE V3 (2026-08-12). The
  // trial grant now sums a per-platform PREMIUM_POST subsidy (0.5/platform)
  // with a whole-number EDIT subsidy, so TRIAL_GRANT_CREDITS is genuinely
  // fractional (22.5) — a half-credit multiple, not an integer. The monthly
  // cycle allotments (PRO/MAX) remain whole because MONTHLY_CREDIT_ALLOTMENT
  // is not derived from PREMIUM_POST at all, but this guard must accept
  // BOTH: it validates the AMOUNT, not a stricter "whole credits only" rule
  // this table no longer promises.
  const credits = input.credits ?? monthlyCreditAllotment(input.plan)!;
  if (!isHalfCreditMultiple(credits) || credits <= 0) {
    throw new InvalidCreditEntryError(
      `a cycle grant must be a positive multiple of 0.5 credits, got ${credits}`,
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
      // `.toNumber()`: `creditsApplied` is a `Prisma.Decimal` (2026-08-15).
      grantedCredits: already.creditsApplied.toNumber(),
      // `.toNumber()`: `balanceCredits` is a `Prisma.Decimal` (2026-08-12).
      balanceCredits: account.balanceCredits.toNumber(),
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
    balanceCredits: posted.account.balanceCredits.toNumber(),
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

export interface ExpireUnusedPlanCreditsInput {
  userId: string;
  /** The LAST GRANTED cycle being closed — `CreditAccount.currentCycleKey`,
   *  never a computed previous key. */
  cycleKey: string;
  idempotencyKey?: string;
  memo?: string | null;
}

export interface ExpireUnusedPlanCreditsResult {
  duplicate: boolean;
  /** Credits swept from the plan pile. 0 when leftover was already 0. */
  expiredCredits: number;
  balanceCredits: number;
  creditAccountId: string;
}

/**
 * THE CYCLE POLICY. Zeros leftover PLAN credits for `cycleKey` and leaves
 * purchased packs. Writes a CreditCycleEvent EXPIRY even when leftover is 0
 * so a retry cannot sweep a later grant.
 *
 * Must run in the SAME transaction as the following grant. Do NOT call
 * `expireCycleCreditsInTx` from the cron — that zeros packs too.
 */
export async function expireUnusedPlanCreditsInTx(
  tx: PrismaTx,
  input: ExpireUnusedPlanCreditsInput,
): Promise<ExpireUnusedPlanCreditsResult> {
  assertCycleKey(input.cycleKey);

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
      expiredCredits: already.creditsApplied.toNumber(),
      balanceCredits: account.balanceCredits.toNumber(),
      creditAccountId: account.id,
    };
  }

  const leftover = account.planBalanceCredits.toNumber();
  const idempotencyKey =
    input.idempotencyKey ?? `credit-plan-expire:${account.id}:${input.cycleKey}`;

  let ledgerEntryId: string | null = null;
  let balanceAfter = account.balanceCredits.toNumber();

  if (leftover > 0) {
    const posted = await postCreditEntryInTx(tx, {
      creditAccountId: account.id,
      type: "EXPIRY",
      amountCredits: -leftover,
      cycleKey: input.cycleKey,
      refType: "CYCLE",
      refId: input.cycleKey,
      idempotencyKey,
      memo: input.memo ?? `Unused plan credits expired for ${input.cycleKey}`,
    });
    ledgerEntryId = posted.entry.id;
    balanceAfter = posted.account.balanceCredits.toNumber();
  }

  await tx.creditCycleEvent.create({
    data: {
      creditAccountId: account.id,
      userId: account.userId,
      cycleKey: input.cycleKey,
      kind: "EXPIRY",
      creditsApplied: leftover,
      ledgerEntryId,
      idempotencyKey,
    },
  });

  return {
    duplicate: false,
    expiredCredits: leftover,
    balanceCredits: balanceAfter,
    creditAccountId: account.id,
  };
}

export async function expireUnusedPlanCredits(
  input: ExpireUnusedPlanCreditsInput,
): Promise<ExpireUnusedPlanCreditsResult> {
  return prisma.$transaction(
    async (tx) => expireUnusedPlanCreditsInTx(tx, input),
    CREDIT_TX_OPTIONS,
  );
}

/**
 * ⚠️ OPERATOR / SUPPORT CAPABILITY — **NOT** THE CYCLE POLICY. ⚠️
 *
 * Zeroes an account's ENTIRE balance and posts a real negative EXPIRY entry for
 * it. As of 2026-07-31 NOTHING CALLS THIS AUTOMATICALLY: credits roll over, and
 * `runCreditCycle` (lib/credits/cycle-driver.ts) does not have an expiry leg.
 * See this file's header for the reversal.
 *
 * It survives the reversal on purpose, because "wipe this balance" remains a
 * real thing an operator legitimately needs — fraud, a chargeback, a refund paid
 * out in cash, an account closure — and rebuilding a safe, idempotent,
 * ledger-correct version of it under incident pressure is exactly when it gets
 * built wrong (a direct write to `balanceCredits`, which would silently break
 * reconciliation forever; see ledger.ts's header).
 *
 * ⚠️ IF YOU ARE ABOUT TO WIRE THIS INTO A SCHEDULED JOB, STOP. That is
 * re-introducing cycle expiry, which the owner reversed. The boundary tests in
 * __tests__/cycle-driver.test.ts will fail, and they are meant to.
 *
 * Deliberately takes NO plan: it is driven entirely by whether a CreditAccount
 * exists, so support can act on a downgraded PRO -> LITE account that still
 * holds a balance. A user who never had an account is a cheap no-op — expiry
 * must never PROVISION an account as a side effect.
 */
export interface ExpireCycleCreditsInput {
  userId: string;
  /**
   * The scope this expiry is booked under, and the idempotency namespace for it
   * (UNIQUE with the account on CreditCycleEvent). Historically a billing-period
   * key because the cron owned this function; an operator run should pass
   * something that names the ACTION — e.g. `"support-2026-07-31-fraud-4412"` —
   * so two unrelated support actions on the same account are not deduped into
   * one, and a re-run of the SAME action is.
   */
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
      // `.toNumber()`: `creditsApplied` is a `Prisma.Decimal` (2026-08-15).
      expiredCredits: already.creditsApplied.toNumber(),
      // `.toNumber()`: `balanceCredits` is a `Prisma.Decimal` (2026-08-12).
      balanceCredits: account.balanceCredits.toNumber(),
      creditAccountId: account.id,
    };
  }

  const idempotencyKey =
    input.idempotencyKey ?? `credit-expire:${account.id}:${input.cycleKey}`;
  // `.toNumber()`: everything below (the comparison, the negated amount, the
  // `creditsApplied` write) operates on a plain number.
  const toExpire = account.balanceCredits.toNumber();

  let ledgerEntryId: string | null = null;
  let balanceAfter = toExpire;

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
      memo:
        input.memo ??
        `operator credit expiry (${input.cycleKey}); balance zeroed by hand — ` +
          `this is NEVER the unused-plan cycle boundary`,
    });
    ledgerEntryId = posted.entry.id;
    balanceAfter = posted.account.balanceCredits.toNumber();
  }

  // ALWAYS written, even when toExpire === 0 and no ledger entry was posted.
  // This zero-credit row is the entire reason this table exists: it is the
  // durable evidence that stops a LATE re-run of the SAME expiry from sweeping
  // a balance granted in between. Under rollover that is no longer reachable
  // from the cron (the cron never expires), but a re-run support script is just
  // as capable of it, so the guard stays.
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

/** Stand-alone entrypoint for the OPERATOR capability. No scheduled caller —
 *  see the docblock on `ExpireCycleCreditsInput` before adding one. */
export async function expireCycleCredits(
  input: ExpireCycleCreditsInput,
): Promise<ExpireCycleCreditsResult> {
  return prisma.$transaction(async (tx) => expireCycleCreditsInTx(tx, input), CREDIT_TX_OPTIONS);
}
