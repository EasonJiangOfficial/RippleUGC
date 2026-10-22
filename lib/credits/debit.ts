/**
 * Hyper Credits — `debitCredits`, the SCHEDULE-TIME charge.
 *
 * Owner spec Q3: "Debit at schedule, refund on failure". This is the debit half.
 *
 * ─── Why insufficiency is a RESULT and not an exception ───────────────────
 * Spec: "Insufficient balance ⇒ BLOCK the schedule, surfacing a buy-top-ups
 * upsell. Never deliver unpaid work; no overdraft; no auto-purchase."
 *
 * Insufficiency is therefore an ORDINARY, EXPECTED outcome that the UI must
 * render, complete with the numbers the upsell needs (required, balance,
 * shortfall). Throwing would push every call site into a try/catch that
 * reconstructs those numbers from a message string. So the contract is:
 *
 *   ok: true   -> charged (or replayed). Proceed with the schedule.
 *   ok: false  -> DO NOT SCHEDULE. `reason` says why; render the upsell for
 *                 INSUFFICIENT_CREDITS.
 *   throws     -> a bug or a lost race (StaleCreditVersionError). Nothing was
 *                 written; retry the whole operation. See errors.ts.
 *
 * A call site must never treat a thrown error as "no credits" or a refusal as
 * "probably fine" — both directions leak unpaid work.
 *
 * ─── FAN-OUT: one post to N accounts is ONE credit ────────────────────────
 * `idempotencyKey` must be derived from the scheduled post GROUP, never from a
 * PostTarget. That makes non-multiplication structural rather than a rule
 * someone has to remember: a scheduling layer that loops over five targets with
 * the same group key charges once, because calls 2..5 are replay acks.
 *
 * ─── Integration note for the scheduling layer (NOT wired here) ───────────
 * Prefer `debitCreditsInTx` inside the SAME transaction that creates the
 * ScheduledPost rows, so "debited" and "scheduled" commit together and a crash
 * between them cannot bill for work that was never queued.
 *
 * ⚠️ THE TRIAL IS NOT METERED AT ALL (owner, 2026-08-13). `debitCreditsInTx`
 * returns NOT_CREDIT_METERED for a trial-funded account BEFORE it reads a
 * balance — see check (0b) below. A trialing creator resolves to MAX, so the
 * plan check alone does NOT catch them, and since `grantTrialCredits` was
 * deleted they have no balance to spend.
 *
 * (`incrementPostUsage`, once warned about here as a no-op that looked like a
 * real quota debit, was deleted the same day. The trial's post budget is a
 * derived count — lib/trial-posts.ts.)
 */
import type { Plan } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getCreditBalance } from "./account";
import { isCreditExemptUser, isCreditMeteredPlan } from "./plans";
// The same single `@/lib/trial-gate` exception `plans.ts`, `effective-plan.ts`
// and `cycle-driver.ts` take — the module is pure (zero imports), so it carries
// nothing across the Railway worker boundary. See __tests__/boundary.test.ts.
import { creditSpendRefusal } from "./kill-switch";
import {
  CreditActionRetiredError,
  IdempotencyPayloadMismatchError,
  InsufficientCreditsError,
} from "./errors";
import { postCreditEntryInTx } from "./ledger";
import { priceCredits, type CurrentBillableAction } from "./rates";
import { acquireCreditAccountLock, CREDIT_TX_OPTIONS, type PrismaTx } from "./tx";

export class ScheduledPostDebitRefusal extends Error {
  readonly name = "ScheduledPostDebitRefusal";
  constructor(readonly reason: "TRANSPORT_OWNED" | "OWNER_MISMATCH") {
    super(reason === "TRANSPORT_OWNED"
      ? "Scheduled post charge belongs to its publishing transport."
      : "Scheduled post charge owner does not match the credit account.");
  }
}

export interface DebitCreditsInput {
  userId: string;
  /**
   * The user's **EFFECTIVE** plan — `effectivePlan(user)` from lib/plan.ts, NOT
   * the raw `user.plan` column (a trialing user's stored plan is not their
   * effective plan).
   *
   * REQUIRED, and checked FIRST: a plan that is not credit-metered (LITE, FREE,
   * ADMIN, ULTRA) returns immediately with `ok: true, metered: false` and NEVER
   * touches the credit tables. This module cannot resolve the plan itself
   * because `effectivePlan` lives in lib/plan.ts, which pulls next-auth and
   * would break the worker.
   */
  plan: Plan;
  /**
   * Priced by the versioned rate table (lib/credits/rates.ts).
   *
   * ⚠️ `CurrentBillableAction`, NOT `BillableAction` — a NEW debit may only be
   * for something the CURRENT table prices. That is what makes "the API rail is
   * not credit-metered" a compile error rather than a convention: `POST` is
   * still a `BillableAction` (v1 ledger rows carry it and must stay repriceable)
   * but is unpriced at v2, so `action: "POST"` no longer type-checks here.
   */
  action: CurrentBillableAction;
  /** Billable OPERATIONS, not per-platform targets. Defaults to 1. */
  unitCount?: number;
  /** Provenance, and the identity the REFUND bound is computed over. Both are
   *  REQUIRED: a debit that cannot be traced back to a reference can never be
   *  refunded when the work permanently fails. */
  refType: string;
  refId: string;
  /** MUST be derived from the post GROUP, never a PostTarget — see header. */
  idempotencyKey: string;
  cycleKey?: string | null;
  memo?: string | null;
}

export type DebitRefusalReason =
  /** Not enough credits. Render the buy-top-ups upsell. */
  | "INSUFFICIENT_CREDITS"
  /** The Hyper Credit kill switch is engaged (or unreadable — it fails CLOSED). */
  | "CREDITS_HALTED"
  /** This specific account is frozen by an operator. */
  | "ACCOUNT_FROZEN";

export type DebitCreditsResult =
  /**
   * The plan is NOT credit-metered (LITE, FREE, ADMIN, ULTRA — see
   * lib/credits/plans.ts), or the user is a FULL admin (check 0a; `plan` is
   * then their MAX). Nothing was charged and no balance was read.
   *
   * ⚠️ `ok: true` IS LOAD-BEARING AND MUST NOT BE "CORRECTED" TO false.
   * The overwhelmingly common call-site shape is:
   *
   *     const res = await debitCredits(...);
   *     if (!res.ok) return blockWithUpsell(res);
   *     // proceed to schedule
   *
   * With `ok: true`, that naive shape does the RIGHT thing for a LITE user:
   * it proceeds, and LITE stays on the old Post-for-Me quota path. With
   * `ok: false` it would block every LITE user with a credits error — the single
   * most likely way this whole design goes wrong (owner spec Q8). Discriminate
   * on `metered` only when you actually need to know.
   */
  | {
      ok: true;
      metered: false;
      reason: "NOT_CREDIT_METERED";
      plan: Plan;
      chargedCredits: 0;
      balanceCredits: 0;
    }
  | {
      ok: true;
      metered: true;
      /** true when this key had already been charged — no new charge occurred. */
      duplicate: boolean;
      chargedCredits: number;
      balanceCredits: number;
      entryId: string;
      rateVersion: number;
    }
  | {
      ok: false;
      metered: true;
      reason: DebitRefusalReason;
      requiredCredits: number;
      balanceCredits: number;
      /** Credits the user must buy to proceed. 0 for a non-balance refusal. */
      shortfallCredits: number;
      message: string;
    };

/**
 * Charge for a billable action, inside a caller-owned transaction.
 *
 * ORDER OF CHECKS IS DELIBERATE:
 *   1. idempotency — a replay of an ALREADY-CHARGED key must succeed even if the
 *      balance has since fallen below the price, or even if the kill switch is
 *      now engaged. The work is already paid for, and possibly already
 *      delivered; refusing the replay would make the caller think it must not
 *      proceed and could strand a paid-for post.
 *      ⚠️ "THE SAME KEY" IS NOT ENOUGH — THE PAYLOAD MUST MATCH TOO. A replay
 *      asking for a different AMOUNT (or reference, or action) is not a retry,
 *      and acking it silently mis-collects. It throws
 *      `IdempotencyPayloadMismatchError`, mirroring `postCreditEntryInTx`.
 *   2. kill switch — fails CLOSED.
 *   3. frozen account.
 *   4. balance.
 */
export async function debitCreditsInTx(
  tx: PrismaTx,
  input: DebitCreditsInput,
): Promise<DebitCreditsResult> {
  // ⛔ (−1) EDITING ONLY (owner, 2026-10-21: *"disable the credits system
  // except for editing"*). Any other action is refused by a THROW, before any
  // read and before any ledger write, on every plan. Boosted posting and
  // boosted deals have no live caller; a stale one fails loud here instead of
  // charging. PREMIUM_POST / BOOSTED_CAMPAIGN stay in BILLABLE_ACTIONS so past
  // ledger rows still render and still refund.
  if (input.action !== "EDIT") throw new CreditActionRetiredError(input.action);

  // ══════════════════════════════════════════════════════════════════════════
  // (0) NOT CREDIT-METERED — THE VERY FIRST CHECK, BEFORE EVERYTHING.
  //
  // Owner spec Q8: LITE is outside the credit system. This returns before the
  // rate lookup, before any account read, before the kill switch, and before
  // any write — so a LITE user cannot be blocked, cannot be charged, and cannot
  // have a CreditAccount materialised as a side effect of scheduling a post.
  //
  // It is deliberately an EXPLICIT PLAN BRANCH and not an emergent consequence
  // of a zero balance: "LITE has 0 credits" and "LITE is not metered" look the
  // same in a table and behave in opposite ways.
  // ══════════════════════════════════════════════════════════════════════════
  // (0a) A FULL ADMIN IS NEVER DEBITED (owner 2026-10-12: *"make it so admin
  // accounts get unlimited credits"*). They resolve to MAX for features, so
  // the plan check alone lets them through; this is the ONE place the charge
  // is waived for them, for every caller at once, read in the caller's own
  // transaction. Same position and same no-op shape as (0): before the replay
  // ack, the kill switch and any write. No ledger row, no account
  // materialised, balance untouched; refunds then find no debit and no-op on
  // their own. Scoped admins and REVIEWERs are NOT exempt — see
  // `isCreditExemptUser` (./plans.ts).
  if (!isCreditMeteredPlan(input.plan) || (await isCreditExempt(input.userId, tx))) {
    return {
      ok: true,
      metered: false,
      reason: "NOT_CREDIT_METERED",
      plan: input.plan,
      chargedCredits: 0,
      balanceCredits: 0,
    };
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ⛔ (0b) THERE IS NO TRIAL BYPASS HERE ANY MORE. A TRIAL SPENDS FOR REAL.
  //
  // Owner ruling, 2026-08-31, verbatim: *"trial is run out of time"* / *"but
  // still issue credits"*. Between 2026-08-13 and that ruling this function
  // read the user's trial columns and returned `NOT_CREDIT_METERED` for any
  // `isTrialFunded` account before any write — the trial was credit-INVISIBLE.
  // The owner reversed that half: the seven-day clock is still the ONLY thing
  // that ends a trial (`isTrialOver`, lib/trial-gate.ts), and inside that
  // window the `TRIAL_CREDIT_GRANT` credits `grantTrialCredits` issues at trial
  // start are REAL currency that EDIT deducts. PREMIUM_POST no longer debits at
  // all (credits are "Editing only" since 2026-10-21).
  //
  // ⛔ DO NOT RE-ADD THE BYPASS, AND DO NOT ADD ANYTHING THAT ENDS A TRIAL ON
  // AN EMPTY BALANCE. A trialing account at zero credits is refused
  // INSUFFICIENT_CREDITS for the one PAID action (editing) and nothing else: normal API posting is free on every plan and never reaches
  // this function, so a spent trial keeps posting until its clock runs out.
  // "Zero credits" and "trial over" are different facts and only the second
  // one is a date.
  //
  // The account that makes this safe is granted at trial START, by every path
  // that stamps `User.trialEndsAt` (see `grantTrialCredits`,
  // lib/credits/activation.ts). A trialing row with NO CreditAccount therefore
  // means the grant failed, and it fails CLOSED here — the absent account
  // refuses the charge below, exactly as it does for any other metered user.
  //
  // ⚠️ LITE / FREE / ADMIN ARE UNAFFECTED. They returned at check (0) above on
  // `isCreditMeteredPlan` and never reached this comment, so LITE still never
  // touches CreditAccount at all and ADMIN is still never charged.
  //
  // ⚠️ THE NIGHTLY CRON STILL GRANTS A TRIAL NOTHING. `rollUserCycle`
  // (./cycle-driver.ts) keeps its own `isTrialFunded` early return, which is a
  // DIFFERENT question: a trialing creator resolves to MAX, and MAX's monthly
  // allotment belongs to a paying subscriber. The trial's funding is one flat
  // 30 grant, never a recurring allotment.
  // ══════════════════════════════════════════════════════════════════════════

  const requiredCredits = priceCredits(input.action, input.unitCount ?? 1);

  let account = await tx.creditAccount.findUnique({ where: { userId: input.userId } });
  if (account && input.refType === "SCHEDULED_POST") {
    // Authorization commits its transport under the same credit lock. Read
    // fresh at READ COMMITTED without taking a reverse credit -> Post row lock.
    await acquireCreditAccountLock(tx, account.id);
    account = await tx.creditAccount.findUniqueOrThrow({ where: { id: account.id } });
  }
  // `.toNumber()` ONCE, immediately: `account.balanceCredits` is a
  // `Prisma.Decimal` (the column is `Decimal` since 2026-08-12's per-platform
  // pricing), and every result field / comparison below expects a plain
  // `number`. Deriving it here keeps the rest of this function reading like
  // the pre-Decimal code.
  const balanceCredits = account?.balanceCredits.toNumber() ?? 0;

  // (1) Replay of an already-charged key: ack it before any gate below.
  if (account) {
    const existing = await tx.creditLedgerEntry.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing && existing.creditAccountId === account.id) {
      // ⚠️ THE PAYLOAD MUST MATCH BEFORE THIS ACKS — AND THIS IS THE ONLY PLACE
      // THAT CAN CHECK IT ON THIS PATH.
      //
      // `postCreditEntryInTx` has always compared the replayed payload
      // (`assertIdempotencyPayloadMatches`, lib/credits/ledger.ts) before acking
      // a known key. This early ack — which exists so an ALREADY-PAID caller is
      // never blocked by a balance that has since fallen, a kill switch that has
      // since engaged, or a freeze — returned before ever reaching it, so a key
      // charged at one amount acked silently at ANY other amount.
      //
      // Both directions are money, and the premium-post seam can reach both:
      //   · charged for 4 platforms, replayed at 1 → 1.5 credits over-collected
      //     and no refund path covers it;
      //   · charged for 1, replayed at 4 → 3 platforms delivered by the partner
      //     for free, with an `ok: true` telling the caller to proceed.
      //
      // A DIFFERENT payload is not a retry, so it fails CLOSED with the same
      // error the ledger raises one layer down. `memo` is deliberately NOT
      // compared: it legitimately differs between the create-time and
      // promotion-time calls for the same post, and it moves no money.
      const replayed: [string, unknown, unknown][] = [
        ["amountCredits", Math.abs(existing.amountCredits.toNumber()), requiredCredits],
        ["refType", existing.refType ?? null, input.refType],
        ["refId", existing.refId ?? null, input.refId],
        ["action", existing.action ?? null, input.action],
      ];
      for (const [field, was, now] of replayed) {
        if (was !== now) {
          throw new IdempotencyPayloadMismatchError(input.idempotencyKey, field, was, now);
        }
      }
      return {
        ok: true,
        metered: true,
        duplicate: true,
        chargedCredits: Math.abs(existing.amountCredits.toNumber()),
        balanceCredits,
        entryId: existing.id,
        rateVersion: existing.rateVersion,
      };
    }
  }

  // An exact paid receipt above is history, not a new charge. New keys must
  // respect transport ownership before balance/eligibility decisions.
  if (account && input.refType === "SCHEDULED_POST") {
    const post = await tx.scheduledPost.findUnique({
      where: { id: input.refId },
      select: { userId: true, publishTransport: true },
    });
    if (post && post.userId !== input.userId) throw new ScheduledPostDebitRefusal("OWNER_MISMATCH");
    if (post && post.publishTransport !== null) throw new ScheduledPostDebitRefusal("TRANSPORT_OWNED");
    // Preserve existing missing-reference semantics; this fence only changes
    // new charges against an existing post owned by another transport/owner.
  }

  // (2) Kill switch — fails CLOSED (engaged OR unreadable both refuse).
  const halted = await creditSpendRefusal(tx);
  if (halted.refused) {
    return {
      ok: false,
      metered: true,
      reason: "CREDITS_HALTED",
      requiredCredits,
      balanceCredits,
      shortfallCredits: 0,
      message: halted.reason,
    };
  }

  // No account = no credits. NEVER auto-provision and NEVER auto-grant here.
  if (!account) {
    return {
      ok: false,
      metered: true,
      reason: "INSUFFICIENT_CREDITS",
      requiredCredits,
      balanceCredits: 0,
      shortfallCredits: requiredCredits,
      message: `no credit balance: ${requiredCredits} credit(s) required`,
    };
  }

  // (3) Frozen account.
  if (account.status === "FROZEN") {
    return {
      ok: false,
      metered: true,
      reason: "ACCOUNT_FROZEN",
      requiredCredits,
      balanceCredits,
      shortfallCredits: 0,
      message: `credit account is FROZEN; no billable work may be scheduled`,
    };
  }

  // (4) Balance. A debit at EXACTLY the balance is allowed; one credit beyond is
  // not. There is no overdraft and no auto-purchase.
  if (balanceCredits < requiredCredits) {
    return {
      ok: false,
      metered: true,
      reason: "INSUFFICIENT_CREDITS",
      requiredCredits,
      balanceCredits,
      shortfallCredits: requiredCredits - balanceCredits,
      message:
        `insufficient credits: ${requiredCredits} required, ${balanceCredits} available ` +
        `(buy ${requiredCredits - balanceCredits} more to continue)`,
    };
  }

  // ══════════════════════════════════════════════════════════════════════════
  // For references OTHER THAN SCHEDULED_POST, CHECK (4) above ran on an
  // unlocked read, and this is where that is paid
  // FOR.
  //
  // `account` was read as the FIRST statement of this transaction, BEFORE
  // `postCreditEntryInTx` takes `pg_advisory_xact_lock` (lib/credits/tx.ts).
  // Two paid actions racing on one account therefore both read the same
  // pre-lock balance, both pass check (4), and the loser is refused by the
  // ledger's authoritative under-lock check — which THROWS
  // `InsufficientCreditsError` (lib/credits/ledger.ts) rather than returning.
  //
  // MEASURED: 20 parallel `debitCredits` of PREMIUM_POST against a balance of
  // exactly 5 → ok=10, refused=0, THREW=10. The money was always correct (final
  // balance 0, Σ ledger == cached balance); what was wrong is the SHAPE of the
  // refusal. This function's contract (lib/credits/tx.ts:32-34) is that a
  // refusal is a typed result and an exception means "nothing was written,
  // retry the WHOLE operation" — so one reason arriving as either shape,
  // depending only on timing, breaks every caller that branches on
  // `reason === "INSUFFICIENT_CREDITS"` and leaves the ones with a redundant
  // pre-read as the only protected callers.
  //
  // ⛔ ONLY `InsufficientCreditsError` IS CONVERTED, AND ONLY HERE. It is the
  // one ledger error that means "the balance moved under us" — a legitimate,
  // expected refusal at this layer, not a programming error (the ledger raises
  // it for its OWN callers, who hand-post a DEBIT with no balance check; see
  // errors.ts). It is raised BEFORE the CAS, so nothing was written and
  // returning is safe. `StaleCreditVersionError`, `CreditAccountFrozenError`
  // and `IdempotencyPayloadMismatchError` keep throwing: they mean retry-the-
  // whole-thing, a state change, and a caller bug respectively.
  // ══════════════════════════════════════════════════════════════════════════
  let posted;
  try {
    posted = await postCreditEntryInTx(tx, {
      creditAccountId: account.id,
      type: "DEBIT",
      amountCredits: -requiredCredits,
      action: input.action,
      unitCount: input.unitCount ?? 1,
      cycleKey: input.cycleKey ?? account.currentCycleKey,
      refType: input.refType,
      refId: input.refId,
      idempotencyKey: input.idempotencyKey,
      memo: input.memo ?? null,
    });
  } catch (err) {
    if (err instanceof InsufficientCreditsError) {
      // The balance the LOCK saw, not the stale one this function read.
      const lockedBalance = err.balanceCredits;
      const shortfallCredits = Math.max(0, requiredCredits - lockedBalance);
      return {
        ok: false,
        metered: true,
        reason: "INSUFFICIENT_CREDITS",
        requiredCredits,
        balanceCredits: lockedBalance,
        shortfallCredits,
        message:
          `insufficient credits: ${requiredCredits} required, ${lockedBalance} available ` +
          `(buy ${shortfallCredits} more to continue)`,
      };
    }
    throw err;
  }

  return {
    ok: true,
    metered: true,
    duplicate: posted.duplicate,
    chargedCredits: requiredCredits,
    balanceCredits: posted.account.balanceCredits.toNumber(),
    entryId: posted.entry.id,
    rateVersion: posted.entry.rateVersion,
  };
}

/**
 * Is this user exempt from every debit? The DB half of `isCreditExemptUser`
 * (./plans.ts), for callers that hold only a `userId` — the debit itself,
 * `quoteCredits` and the /api/credits routes. A missing row is NOT exempt.
 */
export async function isCreditExempt(
  userId: string,
  client: Pick<PrismaTx, "user"> = prisma,
): Promise<boolean> {
  const user = await client.user.findUnique({ where: { id: userId }, select: { adminRole: true } });
  return user !== null && isCreditExemptUser(user);
}

/** Stand-alone entrypoint: opens its own interactive transaction. */
export async function debitCredits(input: DebitCreditsInput): Promise<DebitCreditsResult> {
  return prisma.$transaction(async (tx) => debitCreditsInTx(tx, input), CREDIT_TX_OPTIONS);
}

/**
 * Read-only affordability check for a UI that wants to show the upsell BEFORE
 * the user commits (e.g. disabling a Schedule button).
 *
 * NOT A RESERVATION and NOT A GATE. The balance can change between this call and
 * the debit, so `debitCredits` remains the only authority — never treat a `true`
 * here as permission to deliver work.
 */
export async function quoteCredits(
  userId: string,
  plan: Plan,
  action: CurrentBillableAction,
  unitCount = 1,
): Promise<
  | { metered: false; requiredCredits: 0; balanceCredits: 0; affordable: true; shortfallCredits: 0 }
  /** A full admin: the cost is real and COVERED — never charged (check 0a). */
  | { metered: false; unlimited: true; requiredCredits: number; balanceCredits: 0; affordable: true; shortfallCredits: 0 }
  | { metered: true; requiredCredits: number; balanceCredits: number; affordable: boolean; shortfallCredits: number }
> {
  // EDITING ONLY (2026-10-21): every other action costs nothing, so it quotes
  // the same free, always-affordable answer an unmetered plan gets.
  //
  // Same LITE-first rule as debitCreditsInTx: a non-metered plan is ALWAYS
  // affordable, so a UI that disables the Schedule button on `!affordable`
  // never disables it for a LITE user.
  //
  // ⛔ AND NO TRIAL BYPASS, SINCE 2026-08-31. A trialing creator is metered like
  // any other MAX account, so this quote returns their REAL balance and their
  // REAL shortfall — which is the whole point: `PremiumPostCostSuffix` renders
  // the cost on the Schedule button from this, and the owner asked three times
  // to see it. This must keep agreeing with `debitCreditsInTx` (check 0b there)
  // or the trial is blocked by presentation instead of by policy.
  if (action !== "EDIT" || !isCreditMeteredPlan(plan)) {
    return {
      metered: false,
      requiredCredits: 0,
      balanceCredits: 0,
      affordable: true,
      shortfallCredits: 0,
    };
  }
  const requiredCredits = priceCredits(action, unitCount);
  // Must agree with debit check (0a), or an admin is blocked by presentation.
  if (await isCreditExempt(userId)) {
    return {
      metered: false,
      unlimited: true,
      requiredCredits,
      balanceCredits: 0,
      affordable: true,
      shortfallCredits: 0,
    };
  }
  const { balanceCredits } = await getCreditBalance(userId);
  return {
    metered: true,
    requiredCredits,
    balanceCredits,
    affordable: balanceCredits >= requiredCredits,
    shortfallCredits: Math.max(0, requiredCredits - balanceCredits),
  };
}
