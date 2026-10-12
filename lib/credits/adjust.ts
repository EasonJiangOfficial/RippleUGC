/**
 * Hyper Credits — THE AUDITED MANUAL ADJUSTMENT. The operator's only way to
 * move a credit balance by hand.
 *
 * The ledger has defined an `ADJUSTMENT` entry type since the epic landed and
 * NOTHING has ever posted one, so every make-good, every apology credit and
 * every billing correction has been a hand-written SQL statement against
 * production. This module is that missing caller, and it is deliberately the
 * ONLY one: `app/api/admin/credits/[userId]` calls this, this calls
 * `postCreditEntryInTx`, and there is no third path.
 *
 * ═══ 1 CREDIT = $1. TREAT THIS FILE LIKE THE MONEY IT MOVES ════════════════
 * The direct model is `lib/escrow/adjust.ts` (`postManualEscrowAdjustment`),
 * which solved the same problem for escrow cents. Everything it does, this
 * does: reason required and persisted as the entry's memo, the acting admin
 * persisted as `createdById`, and NO raw `prisma.creditAccount.update`
 * anywhere. The balance change, the immutable ledger row and the audit trail
 * are ONE write, inside one transaction, through the ledger authority.
 *
 * ─── THE BALANCE STAYS DERIVED, IT IS NEVER PATCHED ───────────────────────
 * `balanceCredits = Σ CreditLedgerEntry.amountCredits` is the invariant
 * lib/credits/ledger.ts exists to hold. Writing the column directly would make
 * the cache permanently disagree with the entry sum and silently disable
 * reconciliation forever. So this file contains no `update` against
 * `CreditAccount` and no `create` against `CreditLedgerEntry` — only a call to
 * `postCreditEntryInTx`, which does both atomically under the account's
 * advisory lock and its version CAS. `assertCreditInvariant` therefore stays
 * true across an adjustment, and the admin GET surfaces the derived figure
 * beside the cached one so drift would be visible rather than theoretical.
 *
 * ─── WHAT IS DIFFERENT FROM ESCROW: IDEMPOTENCY IS REAL HERE ──────────────
 * `postManualEscrowAdjustment` mints a fresh `adjustment:<uuid>` per call and
 * says outright that the confirm-step UI is the only safeguard against a
 * double-post. That is not good enough: a double-click on a grant form is the
 * exact bug just found on edit requests, and here it duplicates money.
 *
 * So the CLIENT supplies a durable `clientRef` — one token minted when the
 * form opens, resent verbatim on every submit of THAT form — and the
 * idempotency key is `credit-adjustment:<clientRef>`. A double-click sends the
 * same key twice, `postCreditEntryInTx` finds the committed row under the
 * account lock and returns `duplicate: true`, and exactly ONE entry exists.
 * The guard is server-side and structural (a UNIQUE index on
 * `CreditLedgerEntry.idempotencyKey`), not a disabled button.
 *
 * ⚠️ AND A REPLAYED KEY WITH A DIFFERENT AMOUNT IS NOT A RETRY.
 * `assertIdempotencyPayloadMatches` throws `IdempotencyPayloadMismatchError`
 * rather than acking it, so an admin who edits the amount and resubmits
 * without reopening the form gets a loud error instead of a silent no-op that
 * looks like it worked.
 *
 * PRISMA-ONLY, worker-safe by construction (no `next/*`, no `next-auth`), the
 * same contract every module under lib/credits/ holds —
 * lib/credits/__tests__/boundary.test.ts enforces it at every depth.
 */
import type { Plan } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getOrCreateCreditAccountInTx } from "./account";
import { CREDIT_CENTS } from "./cash-value";
import {
  CREDIT_EFFECTIVE_PLAN_SELECT,
  resolveEffectivePlan,
} from "./effective-plan";
import {
  CreditAccountNotFoundError,
  InvalidCreditEntryError,
} from "./errors";
import {
  deriveCreditBalance,
  postCreditEntryInTx,
  type PostCreditEntryResult,
} from "./ledger";
import { isCreditExemptUser, isCreditMeteredUser } from "./plans";
import { isHalfCreditMultiple } from "./rates";
import {
  acquireCreditAccountLock,
  CREDIT_TX_OPTIONS,
  type PrismaTx,
} from "./tx";

/**
 * Above this magnitude the caller MUST have confirmed the figure explicitly.
 *
 * 100 credits is $100. Below it an adjustment is a routine make-good; at or
 * above it an admin is moving real money and an extra typed digit is the
 * failure mode (the brief's "silent 10,000-credit grant"). The route refuses
 * an unconfirmed request over this line, and the UI's confirmation states the
 * amount in BOTH credits and dollars so a misread magnitude is visible in the
 * unit an operator actually thinks in.
 *
 * ⚠️ THE CONFIRMATION IS ENFORCED ON THE SERVER, NOT BY THE DIALOG. A dialog
 * is a client-side courtesy that a stale bundle, a curl, or a future refactor
 * can skip; `confirmed` in the request body cannot be skipped, because this
 * module refuses without it.
 */
export const CREDIT_ADJUSTMENT_CONFIRM_THRESHOLD_CREDITS = 100;

/**
 * The hard per-adjustment ceiling. Refused outright, confirmed or not.
 *
 * 5,000 credits = $5,000, matching `lib/escrow/adjust.ts`'s
 * DEFAULT_MAX_ADJUSTMENT_ABS_CENTS ($5,000.00) so the two break-glass tools
 * cap an operator at the same amount of money. Escrow routes an over-cap
 * amount to a second-admin proposal queue instead of refusing it.
 *
 * ponytail: no proposal queue here — a refusal, not a two-admin workflow.
 * Escrow's queue exists because brand deposits legitimately exceed $5,000; a
 * credit make-good does not, and nobody asked for one. If a genuine
 * over-ceiling correction ever comes up, the lazy upgrade is several
 * adjustments with their own reasons, which reads better in the ledger anyway.
 * Build the proposal queue only if that becomes routine.
 */
export const CREDIT_ADJUSTMENT_MAX_CREDITS = 5_000;

export type CreditAdjustmentRefusal =
  /**
   * ⚠️ THE ACCOUNT cannot hold credits — NOT "the plan name is not in a list".
   *
   * This refusal was originally keyed to `isCreditMeteredPlan(plan)`, a
   * TIER-level check, and that was wrong in the one case that matters most.
   * An ACTIVE TRIAL resolves to an effective plan of MAX
   * (`resolveEffectivePlan`), so a plan-name check waved every trialing
   * account straight through — including a LEGACY LITE row that was moved
   * onto a trial, which also resolves to MAX. The grant then wrote a real
   * ledger entry into an account that `debitCredits` structurally never
   * charges (check 0b returns NOT_CREDIT_METERED for a trial-funded account
   * before it reads any balance), so the balance was money-shaped and
   * unspendable.
   *
   * The rule is keyed to the SAME predicate the debit authority uses:
   * `isCreditMeteredUser`. The principle is unchanged and is the only one that
   * matters here — IF CREDITS CANNOT LEAVE THE ACCOUNT, CREDITS MUST NOT BE PUT
   * INTO IT — but the cohort it excludes shrank on 2026-08-31.
   *
   * ⚠️ A TRIAL CAN HOLD CREDITS AGAIN. Owner, 2026-08-31: *"but still issue
   * credits"*. A trialing creator is metered, is charged for EDIT and
   * PREMIUM_POST, and can therefore spend anything an operator puts in — so the
   * refusal below no longer fires for them and its trial-specific sentence has
   * been deleted rather than left to mislead. What remains excluded is LITE,
   * FREE, ADMIN and ULTRA: tiers that genuinely never spend.
   *
   * ⚠️ IT IS SIGN-RESTRICTED, NOT SYMMETRIC. A POSITIVE grant is refused,
   * always. A NEGATIVE correction against a balance that already exists is
   * NOT — see `postManualCreditAdjustment`. Refusing both is what left a
   * downgraded creator's purchased credits unspendable AND unfixable.
   */
  | "ACCOUNT_CANNOT_HOLD_CREDITS"
  /** No such user. Fails CLOSED — never "not metered, so harmless". */
  | "USER_NOT_FOUND"
  /**
   * This `clientRef` already posted a DIFFERENT adjustment. The admin edited
   * the amount and resubmitted the same form after it had already committed —
   * see the file header. Refused with what was ACTUALLY recorded, so it can
   * neither silently no-op nor double.
   */
  | "CLIENT_REF_ALREADY_USED"
  /** Over CREDIT_ADJUSTMENT_CONFIRM_THRESHOLD_CREDITS and not confirmed. */
  | "CONFIRMATION_REQUIRED"
  /** Over CREDIT_ADJUSTMENT_MAX_CREDITS. Refused outright. */
  | "OVER_MAX"
  /** A negative adjustment larger than the balance. No overdraft, ever. */
  | "INSUFFICIENT_CREDITS"
  /**
   * ⚠️ THE ADMIN IS THE TARGET, AND THE ADMIN IS ONLY A SCOPED ADMIN.
   *
   * `manage.credits` is a DELEGATED grant — the whole point of the surface
   * registry is that the owner can hand it to a partner or a support person
   * without handing over the platform. Nothing compared the target id to the
   * acting admin's id, so a holder of `page:manage` + `manage.credits` could
   * book themselves any amount up to CREDIT_ADJUSTMENT_MAX_CREDITS, over and
   * over, with a fresh `clientRef` each time. 1 credit = $1. That is not a
   * privilege escalation into another feature; it is the feature paying out.
   *
   * A FULL admin adjusting their OWN balance is still allowed. That predates
   * scoped admins, it is a real support move on the owner's own test account,
   * and a full admin can already set their own plan to ADMIN (unlimited
   * credits) anyway — refusing it here would buy nothing and break a working
   * path. The escalation being closed is specifically the SCOPED one.
   */
  | "SELF_TARGET_NOT_PERMITTED";

export type PostManualCreditAdjustmentResult =
  | {
      ok: true;
      entry: PostCreditEntryResult["entry"];
      account: PostCreditEntryResult["account"];
      /** true when this exact `clientRef` had already posted — a replay ack.
       *  NOTHING was written and the balance did not move a second time. */
      duplicate: boolean;
    }
  | {
      ok: false;
      refusal: CreditAdjustmentRefusal;
      /** Operator-readable, and the string the UI shows verbatim. */
      message: string;
    };

/**
 * ═══ CAN THIS ACCOUNT HOLD AND SPEND CREDITS AT ALL? ═══════════════════════
 *
 * ONE answer, read by BOTH the admin GET (to decide whether to offer the form
 * at all) and the POST (to decide whether to refuse). Two copies of this rule
 * is how the screen ends up telling an operator something the write path then
 * contradicts.
 *
 * ⚠️ THE CALLER DOES NOT GET TO PASS A PLAN. It is resolved here, from the
 * user's own columns, precisely because "pass me the effective plan" is what
 * let a trialing account through: the caller passed MAX, which was correct,
 * and MAX is metered, which was also correct, and the account still could not
 * hold credits. The trial columns have to be in scope at the point of the
 * decision, so the decision lives where they are.
 */
export type CreditHoldability =
  | { canHold: true; plan: Plan }
  | {
      canHold: false;
      plan: Plan | null;
      refusal: "ACCOUNT_CANNOT_HOLD_CREDITS" | "USER_NOT_FOUND";
      /** Operator-readable, and shown verbatim on the admin screen. */
      reason: string;
    };

export async function resolveCreditHoldability(
  userId: string,
  client: PrismaTx | typeof prisma = prisma,
  now: Date = new Date(),
): Promise<CreditHoldability> {
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { ...CREDIT_EFFECTIVE_PLAN_SELECT, adminRole: true },
  });
  if (!user) {
    return {
      canHold: false,
      plan: null,
      refusal: "USER_NOT_FOUND",
      reason: "That user does not exist.",
    };
  }

  const plan = user.adminRole === "ADMIN" ? "MAX" : resolveEffectivePlan(user, now);

  // THE predicate — the same one `debitCreditsInTx` gates on. See the refusal
  // type's docblock for why a plan-name check was not enough.
  // ⚠️ A FULL ADMIN CAN HOLD credits although it is not metered (2026-10-12):
  // admins may still buy a pack (owner 2026-08-31, app/api/credits/packs), and
  // refusing here would strand that payment at the top-up webhook. The credits
  // simply sit unspent — `debitCreditsInTx` never charges an admin.
  if (isCreditMeteredUser({ ...user, plan }, now) || isCreditExemptUser(user)) {
    return { canHold: true, plan };
  }

  // ⛔ THE TRIAL BRANCH THAT USED TO BE HERE IS GONE (2026-08-31). It said
  // *"This account is on a free trial, which is outside the credit system
  // entirely... credits put into it would be unspendable. Wait until the trial
  // converts"*. Every clause of that is now false: the owner put the trial back
  // ON credits (*"but still issue credits"*), a trialing creator IS metered
  // (`isCreditMeteredUser`) and returns `canHold: true` at the check above, and
  // their credits ARE spendable. Reaching this line therefore means the account
  // is on a non-metered TIER, which has exactly one operator action.
  return {
    canHold: false,
    plan,
    refusal: "ACCOUNT_CANNOT_HOLD_CREDITS",
    reason:
      `${plan} is outside the credit system, so this account cannot hold credits. ` +
      "Only Pro and Max are credit-metered. Move the account to a credit plan first, " +
      "then adjust.",
  };
}

export interface PostManualCreditAdjustmentInput {
  /** Whose balance moves. */
  userId: string;
  /** SIGNED credits. Positive grants, negative deducts. Never zero. */
  amountCredits: number;
  /** REQUIRED. Persisted verbatim as the ledger entry's memo. */
  reason: string;
  /** REQUIRED. The acting admin, persisted as the entry's `createdById` —
   *  the ledger REJECTS an ADJUSTMENT without it. */
  adminUserId: string;
  /** REQUIRED. The client's durable reference for THIS adjustment; the whole
   *  double-click guard. See the file header. */
  clientRef: string;
  /** The operator explicitly confirmed the figure. Required above
   *  CREDIT_ADJUSTMENT_CONFIRM_THRESHOLD_CREDITS. */
  confirmed?: boolean;
}

/** Render a signed credit amount as dollars for a human: `-12.5 -> "-$12.50"`.
 *  Integer cents throughout — see lib/credits/cash-value.ts on why no float. */
export function creditsAsDollars(amountCredits: number): string {
  const cents = Math.round(amountCredits * CREDIT_CENTS);
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const fraction = abs % CREDIT_CENTS;
  const whole = (abs - fraction) / CREDIT_CENTS;
  return `${negative ? "-" : ""}$${whole}.${String(fraction).padStart(2, "0")}`;
}

/**
 * Post an audited manual ADJUSTMENT for `userId`.
 *
 * Business refusals come back as `ok: false` with a reason the operator can
 * read, because every one of them is an ordinary outcome an admin form has to
 * render. A THROW means a bug or a lost race — the same split
 * `debitCredits` uses, for the same reason.
 */
export async function postManualCreditAdjustment(
  input: PostManualCreditAdjustmentInput,
  client: typeof prisma = prisma,
): Promise<PostManualCreditAdjustmentResult> {
  const reason = input.reason.trim();
  if (!reason) {
    throw new InvalidCreditEntryError(
      "A reason is required for a manual credit adjustment.",
    );
  }
  if (!input.adminUserId) {
    // Defense in depth. The route's requireAdmin() should make this
    // unreachable, and postCreditEntryInTx would otherwise be the first thing
    // to notice — deep inside a transaction, with a less obvious message.
    throw new InvalidCreditEntryError(
      "adminUserId is required to post a credit ADJUSTMENT",
    );
  }
  if (!input.clientRef.trim()) {
    // Without it there is no double-click guard at all, so a missing ref is a
    // caller bug and must never be papered over with a fresh uuid.
    throw new InvalidCreditEntryError(
      "clientRef is required — it is what makes an adjustment idempotent",
    );
  }
  if (!isHalfCreditMultiple(input.amountCredits) || input.amountCredits === 0) {
    throw new InvalidCreditEntryError(
      `amountCredits must be a non-zero multiple of 0.5, got ${input.amountCredits}`,
    );
  }

  /**
   * ═══ NOBODY DELEGATED PAYS THEMSELVES ═══════════════════════════════════
   * See `SELF_TARGET_NOT_PERMITTED`. The check lives HERE and not in the route
   * because this function is the single authority every caller of a manual
   * adjustment routes through — a guard in `app/api/admin/credits/[userId]`
   * would be correct today and stale the moment a second caller appears.
   *
   * The extra read only happens when the target IS the admin, so the ordinary
   * path costs nothing. It FAILS CLOSED: an admin row that cannot be read is
   * treated as not-a-full-admin.
   */
  if (input.userId === input.adminUserId) {
    const actor = await client.user.findUnique({
      where: { id: input.adminUserId },
      select: { adminRole: true },
    });
    if (actor?.adminRole !== "ADMIN") {
      return {
        ok: false,
        refusal: "SELF_TARGET_NOT_PERMITTED",
        message:
          "You cannot adjust your own credit balance. Ask a full admin to make " +
          "this adjustment for you.",
      };
    }
  }

  // ⚠️ HOLDABILITY FIRST, BEFORE ANY ACCOUNT IS READ OR CREATED. A LITE, FREE
  // or TRIAL-FUNDED user must never get a CreditAccount row as a side effect of
  // an admin typo — `getOrCreateCreditAccountInTx` below WOULD create one.
  const holdability = await resolveCreditHoldability(input.userId, client);
  if (!holdability.canHold) {
    /**
     * ═══ THE GATE IS SIGN-AWARE, AND THAT IS WHAT ENFORCES THE RULE ════════
     *
     * This refusal used to fire before the SIGN of the adjustment was known,
     * which made it symmetric — and a symmetric refusal on an account that
     * ALREADY holds credits is not a rule, it is a trap.
     *
     * The real sequence: a PRO buys credits (1 credit = $1 of their money),
     * then downgrades to LITE. Nothing deletes the CreditAccount, so the
     * balance survives the plan change while `isCreditMeteredUser` turns
     * false. `debitCredits` then never spends it. The creator had paid, could
     * not spend, could not see it anywhere they'd look — AND NO ADMIN COULD
     * PUT IT RIGHT, because the only tool that moves a balance by hand refused
     * a corrective DEDUCTION for exactly the reason it refuses a grant.
     *
     * So a NEGATIVE adjustment is allowed through when — and only when — there
     * is an existing balance to correct:
     *
     *   • It cannot ADD to an account that must not hold credits. Positive
     *     stays refused, unconditionally. "LITE can never hold credits" is
     *     untouched; the sign restriction is what keeps it untouched.
     *   • It can only move the balance TOWARD ZERO. The bound is the ordinary
     *     no-overdraft clamp every deduction already obeys (below, against
     *     `account.balanceCredits`) — reused deliberately rather than
     *     duplicated, so there is ONE rule about not going negative.
     *   • With no account, or nothing left on it, the ordinary refusal stands.
     *     Otherwise a deduction would become a back door that materialises a
     *     CreditAccount for a plan that must never have one.
     *   • USER_NOT_FOUND still fails CLOSED at any sign. A missing row is a bug
     *     or a race, never a licence to touch money.
     *
     * This is the ONLY mechanism that can enforce "LITE holds no credits" on a
     * balance that already exists. The alternative — zeroing it automatically
     * on downgrade — destroys paid-for value with no operator, no stated
     * reason and no refund attached to it. Here the correction is an audited
     * ADJUSTMENT: a named admin, a required reason, an immutable ledger entry
     * a refund can be reconciled against.
     */
    const correcting =
      input.amountCredits < 0 &&
      holdability.refusal === "ACCOUNT_CANNOT_HOLD_CREDITS";
    const stranded = correcting
      ? await client.creditAccount.findUnique({ where: { userId: input.userId } })
      : null;

    if (!stranded || stranded.balanceCredits.toNumber() <= 0) {
      return {
        ok: false,
        refusal: holdability.refusal,
        message: holdability.reason,
      };
    }
  }

  const magnitude = Math.abs(input.amountCredits);
  if (magnitude > CREDIT_ADJUSTMENT_MAX_CREDITS) {
    return {
      ok: false,
      refusal: "OVER_MAX",
      message:
        `${magnitude} credits (${creditsAsDollars(magnitude)}) is over the ` +
        `${CREDIT_ADJUSTMENT_MAX_CREDITS}-credit per-adjustment ceiling ` +
        `(${creditsAsDollars(CREDIT_ADJUSTMENT_MAX_CREDITS)}). Post smaller ` +
        `adjustments, each with its own reason.`,
    };
  }
  if (magnitude >= CREDIT_ADJUSTMENT_CONFIRM_THRESHOLD_CREDITS && !input.confirmed) {
    return {
      ok: false,
      refusal: "CONFIRMATION_REQUIRED",
      message:
        `${magnitude} credits is ${creditsAsDollars(magnitude)} of real value. ` +
        `Confirm the amount to post it.`,
    };
  }

  const clientRef = input.clientRef.trim();
  // ⚠️ THE KEY BINDS THE WHOLE INTENT, not just an opaque id. Same key ⇒ same
  // USER, same AMOUNT, same DIRECTION (the sign is part of the amount), same
  // form session. An opaque `credit-adjustment:<ref>` left "same key ⇒ same
  // money" as something `assertIdempotencyPayloadMatches` had to notice after
  // the fact; here it is true by construction and readable in the row.
  const idempotencyKey = `credit-adjustment:${input.userId}:${input.amountCredits}:${clientRef}`;

  // ONE transaction: get-or-create the account, then post through the ledger
  // authority. No raw balance write exists in this file — see the header.
  const result = await client.$transaction(async (tx: PrismaTx) => {
    const account = await getOrCreateCreditAccountInTx(tx, input.userId);

    // ⚠️ ONE FORM SESSION MAY COMMIT AT MOST ONE ADJUSTMENT.
    //
    // Because the key now carries the amount, an admin who edits the number
    // and resubmits the SAME form produces a DIFFERENT key — which, on its
    // own, would post a second real grant on top of one that had already
    // committed while they thought it had failed. That is the exact
    // "I edited the number and resubmitted" double this guard exists to make
    // impossible.
    //
    // `refId` is the clientRef, so one indexed read answers "has this form
    // already put money into this account?". Taken UNDER THE ACCOUNT'S
    // ADVISORY LOCK (the same lock `postCreditEntryInTx` takes as its first
    // statement) so two concurrent submits of one form cannot both pass it —
    // a plain read before the lock would be a genuine race on a money path.
    await acquireCreditAccountLock(tx, account.id);
    const priorForThisForm = await tx.creditLedgerEntry.findMany({
      where: {
        creditAccountId: account.id,
        refType: "MANUAL_ADJUSTMENT",
        refId: clientRef,
      },
    });
    const conflicting = priorForThisForm.find(
      (entry) => entry.amountCredits.toNumber() !== input.amountCredits,
    );
    if (conflicting) {
      // NOT a silent no-op and NOT a second grant: say exactly what landed, in
      // both units, so the admin can decide what the correction should now be.
      const recorded = conflicting.amountCredits.toNumber();
      return {
        ok: false as const,
        refusal: "CLIENT_REF_ALREADY_USED" as const,
        message:
          `This form already posted ${recorded > 0 ? "+" : ""}${recorded} credits ` +
          `(${creditsAsDollars(recorded)}) to this account. Nothing was posted just now. ` +
          `Reload the panel to see the ledger, then start a new adjustment if a further ` +
          `correction is still needed.`,
      };
    }

    // NO OVERDRAFT. `postCreditEntryInTx` throws InsufficientCreditsError for
    // this, but a deduction larger than the balance is an ORDINARY operator
    // mistake the form has to render, not an exception — so it is checked here
    // and returned as a refusal. The ledger's own guard (and the DB CHECK
    // constraint behind it) remain the real backstop.
    const balance = account.balanceCredits.toNumber();
    if (input.amountCredits < 0 && balance + input.amountCredits < 0) {
      return {
        ok: false as const,
        refusal: "INSUFFICIENT_CREDITS" as const,
        message:
          `Cannot deduct ${magnitude} credits: the balance is ${balance}. ` +
          `Credits never go negative.`,
      };
    }

    const posted = await postCreditEntryInTx(tx, {
      creditAccountId: account.id,
      type: "ADJUSTMENT",
      amountCredits: input.amountCredits,
      refType: "MANUAL_ADJUSTMENT",
      // The form session, so the one-adjustment-per-form guard above has an
      // indexed column to read (@@index([creditAccountId, refType, refId])).
      refId: clientRef,
      idempotencyKey,
      // THE AUDIT: the operator's justification, stored verbatim, and the
      // admin who typed it. Neither is optional.
      memo: reason,
      createdById: input.adminUserId,
    });
    return {
      ok: true as const,
      entry: posted.entry,
      account: posted.account,
      duplicate: posted.duplicate,
    };
  }, CREDIT_TX_OPTIONS);

  return result;
}

/**
 * The admin's read side: the account's CACHED balance beside the DERIVED one.
 *
 * Returning both is the point. `deriveCreditBalance` replays every ledger entry
 * from first principles, so `inSync: false` on this screen means the cache and
 * the history disagree — the drift `assertCreditInvariant` exists to catch,
 * shown to the operator instead of only to a nightly sweep. It is also the
 * standing proof that an adjustment moved the balance BY POSTING, not by
 * patching a column: patch the column and this flips false immediately.
 *
 * Never creates an account — an admin opening a user's credit panel must not
 * materialise a billing row.
 */
export interface AdminCreditView {
  hasAccount: boolean;
  creditAccountId: string | null;
  balanceCredits: number;
  planBalanceCredits: number;
  /** Replayed from the ledger. Equals `balanceCredits` on a healthy account. */
  derivedBalanceCredits: number;
  inSync: boolean;
  lifetimeGrantedCredits: number;
  lifetimeSpentCredits: number;
  status: "ACTIVE" | "FROZEN";
  currentCycleKey: string | null;
  entryCount: number;
}

export async function readAdminCreditView(
  userId: string,
  client: typeof prisma = prisma,
): Promise<AdminCreditView> {
  const account = await client.creditAccount.findUnique({ where: { userId } });
  if (!account) {
    return {
      hasAccount: false,
      creditAccountId: null,
      balanceCredits: 0,
      planBalanceCredits: 0,
      derivedBalanceCredits: 0,
      inSync: true,
      lifetimeGrantedCredits: 0,
      lifetimeSpentCredits: 0,
      status: "ACTIVE",
      currentCycleKey: null,
      entryCount: 0,
    };
  }

  let derived;
  try {
    derived = await deriveCreditBalance(account.id, client);
  } catch (err) {
    // Only reachable if the account vanished between the two reads. Surfacing
    // "no account" is the honest answer; inventing a derived figure is not.
    if (err instanceof CreditAccountNotFoundError) {
      return {
        hasAccount: false,
        creditAccountId: null,
        balanceCredits: 0,
        planBalanceCredits: 0,
        derivedBalanceCredits: 0,
        inSync: true,
        lifetimeGrantedCredits: 0,
        lifetimeSpentCredits: 0,
        status: "ACTIVE",
        currentCycleKey: null,
        entryCount: 0,
      };
    }
    throw err;
  }

  const cached = account.balanceCredits.toNumber();
  return {
    hasAccount: true,
    creditAccountId: account.id,
    balanceCredits: cached,
    planBalanceCredits: account.planBalanceCredits.toNumber(),
    derivedBalanceCredits: derived.balanceCredits,
    inSync: cached === derived.balanceCredits,
    lifetimeGrantedCredits: account.lifetimeGrantedCredits.toNumber(),
    lifetimeSpentCredits: account.lifetimeSpentCredits.toNumber(),
    status: account.status,
    currentCycleKey: account.currentCycleKey,
    entryCount: derived.entryCount,
  };
}
