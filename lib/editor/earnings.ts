/**
 * lib/editor/earnings.ts — EDITOR PAY: RECORDED, NEVER PAID (owner spec Q13).
 *
 * ═══ ⛔ MONEY IS OFF IN THIS UNIT, AND THAT IS STRUCTURAL ═══════════════════
 * Q13: "Paid per job, Ripple pays them" — plus an explicit, non-negotiable build
 * order: ship the job/claim/delivery flow with earnings merely RECORDED, and put
 * actual money movement behind a flag that is OFF until the owner turns it on.
 *
 * So this module accrues a row and STOPS. There is deliberately:
 *   - NO payout call site. Not a disabled one, not a flag-guarded one, NONE.
 *     There is nothing here that could move money even if every flag in the
 *     process were flipped, because no payout rail is imported at all.
 *   - NO write of any status that could MOVE money. This module writes exactly
 *     two: "RECORDED" (the accrual) and "FORFEITED" (the accrual being taken
 *     back — see `forfeitEditorEarningInTx`). Both are bounded at the DATABASE
 *     level by `EditorEarning_status_allowed`, so introducing PAID/FAILED still
 *     requires a deliberate `ALTER TABLE`, and both are money-DECREASING or
 *     money-neutral: FORFEITED removes a row from the withdrawable pool and can
 *     never add one to it.
 *   - NO touch of `PAYMENT_MODE`. Q13 is explicit that editor payouts must not
 *     become the reason someone flips it.
 *
 * ═══ ⛔ "WITHDRAWN AS MONEY" IS A DIFFERENT LANE, AND IT IS NOT THIS ONE ════
 * Owner, 2026-08-08: *"Editor should get credits and then the credits can be
 * withdrawn as money. One credit is $1 USD."* The SECOND sentence lands here —
 * it is what makes `EDITOR_PAY_RATE_CENTS_V3 = 350` a derived number instead of
 * a guess. The FIRST describes a WITHDRAWAL, which is money movement, and this
 * module still records and stops. Nothing below withdraws, and the accrual path
 * gained no money capability from that sentence. A withdrawal would go through
 * the flag-gated rail in lib/editor/payout.ts, in its own reviewed unit.
 *
 * `EDITOR_PAYOUTS_ENABLED` below is the flag, and it is a hard-coded `false`
 * rather than an env read ON PURPOSE: an env-driven flag can be turned on by
 * configuration in an environment nobody reviewed, whereas this one cannot
 * change without a code change, a diff, and a review. `assertPayoutsDisabled`
 * exists so the future payout unit has an obvious, greppable seam.
 *
 * ═══ ⛔ THIS IS NOT ESCROW AND MUST NEVER BECOME IT ═════════════════════════
 * `EscrowAccount` / `EscrowLedgerEntry` model BRAND-FUNDED CREATOR earnings —
 * Ripple holding a THIRD PARTY's money, which is the verified CA
 * escrow-licensing exposure behind the standing "never flip PAYMENT_MODE"
 * constraint. Paying an editor out of Ripple's OWN revenue for services rendered
 * is an ordinary contractor payment and a legally different thing.
 *
 * Mixing them corrupts BOTH audits: an escrow reconciliation would see entries
 * with no funding brand, and an editor-pay report would see brand float it has
 * no claim on. Hence a separate table, and NO import of any escrow module
 * anywhere in this file (asserted by lib/editor/__tests__/earnings.test.ts).
 *
 * ═══ IDEMPOTENCY ═══════════════════════════════════════════════════════════
 * `EditorEarning.editRequestId` is `@unique`. Recording is therefore idempotent
 * by CONSTRAINT, not by a prior read: a retried delivery transition collides
 * (P2002) and is swallowed as a no-op, so an editor can never be credited twice
 * for one job. Same discipline as `mintEditTask`'s unique-on-scheduledPostId.
 *
 * lib-only + WORKER-SAFE: Prisma only.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
// Both PURE (no Prisma, no Next) — the worker-safety of this module is intact.
// Imported from the leaf modules rather than the `@/lib/credits` barrel, the
// same way lib/credits/packs.ts reads the rate table, so the accrual path does
// not drag the whole credit engine in behind it.
import { CREDIT_CENTS, formatCredits } from "@/lib/credits/cash-value";
import { CREDIT_RATE_VERSION, priceCredits } from "@/lib/credits/rates";
import { dayKeysInWindow, toDateKey } from "@/lib/workspace/date-keys";
import { EDITOR_PAY_RATE_CENTS_V3 } from "@/lib/editor/pay-rate-constants";
import { isOrgStaffRipplePaySkippedInTx } from "@/lib/editor/org-staff-pay";

export { EDITOR_PAY_RATE_CENTS_V3 } from "@/lib/editor/pay-rate-constants";

type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

/**
 * ⛔ THE PAYOUT KILL FLAG *FOR THIS MODULE*. Still hard-coded `false`, and it
 * stays that way: NOTHING in this file may ever move money, and there is still
 * no payout rail imported here.
 *
 * ═══ THERE ARE NOW TWO GATES, AND THIS IS THE INNER ONE ════════════════════
 * The payout RAIL lives in `lib/editor/payout.ts` and is gated on the
 * `EDITOR_PAYOUT_ENABLED` environment variable (`lib/editor/payout-flag.ts`),
 * which fails CLOSED — absent or blank means disabled. That is the flag Q13's
 * build order asks for ("put the actual money movement behind a flag that is
 * OFF until the owner turns it on"), because turning payouts on must not
 * require a deploy.
 *
 * This constant is NOT that flag and is not redundant with it. It guards the
 * ACCRUAL module: it is the assertion that the recording path has no money
 * capability at all, independent of any environment. Flipping it would not
 * enable payouts, and no environment variable can change it.
 */
export const EDITOR_PAYOUTS_ENABLED = false as const;

/**
 * The status an ACCRUAL is written with, and the one that means "this editor is
 * owed this money". Bounded at the DB level too (`EditorEarning_status_allowed`).
 */
export const EDITOR_EARNING_STATUS_RECORDED = "RECORDED" as const;

/**
 * ⛔ THE EDITOR LOST THIS MONEY. Owner, 2026-08-15: the first editor forfeits
 * the payment in every non-delivery case.
 *
 * ═══ WHY A STATUS AND NOT ONLY A NULLABLE STAMP ════════════════════════════
 * Because `status` is the column the money seams ALREADY read, so a forfeit
 * expressed here fails CLOSED everywhere at once and needs no edit to any of
 * them:
 *   · `getEditorWithdrawalSummary` sums `status: "RECORDED"` — the WITHDRAWABLE
 *     BALANCE, the one figure that turns into real cash;
 *   · `payEditorEarning` refuses anything whose status is not "RECORDED";
 *   · `GET /api/admin/editor-earnings` lists `status: "RECORDED"`.
 * A stamp-only design leaves all three reading RECORDED and paying money that
 * has been forfeited — fail-OPEN, and silent until someone withdraws it.
 *
 * The stamps (`forfeitedAt` / `forfeitReason` / `forfeitedByUserId`) are the
 * AUDIT TRAIL and are written in the SAME statement;
 * `EditorEarning_forfeit_coherent` makes the two inseparable at the database
 * level so neither can be written without the other.
 */
export const EDITOR_EARNING_STATUS_FORFEITED = "FORFEITED" as const;

/**
 * The four ways an accrual can be lost — CHECK-bounded in the DB
 * (`EditorEarning_forfeitReason_allowed`).
 *
 * They are a CLOSED SET for the same reason `EditRequestIssue.reasonCode` is:
 * "why did this editor lose $3.50" has to be answerable and aggregatable from
 * the row itself. Each one is a genuinely different event with a different
 * actor, and collapsing them would make the answer useless:
 */
export const EDITOR_FORFEIT_REASON = {
  /** The creator re-pooled a job that went past its delivery deadline. */
  LATE_REPOOL: "LATE_REPOOL",
  /** The creator cancelled + refunded a job that went past its deadline. */
  LATE_REFUND: "LATE_REFUND",
  /** The editor handed the job back themselves, on time or not. */
  VOLUNTARY_RELEASE: "VOLUNTARY_RELEASE",
  /**
   * Nobody chose. The creator's grace window expired and the sweep cancelled +
   * refunded on their behalf. `forfeitedByUserId` is NULL for this one — no
   * human acted, and recording the creator as the actor would be a lie about
   * the one case where they did nothing at all.
   */
  LATE_AUTO_REFUND: "LATE_AUTO_REFUND",
} as const;

export type EditorForfeitReason =
  (typeof EDITOR_FORFEIT_REASON)[keyof typeof EDITOR_FORFEIT_REASON];

/**
 * ═══ THE ONE PREDICATE FOR "MONEY THIS EDITOR ACTUALLY HAS" ════════════════
 * Every read that reports, totals or charts an editor's earnings must exclude
 * forfeited rows, or the dashboard shows money the withdrawal page will refuse
 * to pay out. Declared ONCE so a second `status: { not: ... }` written out
 * somewhere else cannot disagree with this one.
 *
 * `not` rather than `equals: "RECORDED"`, deliberately: PAID and FAILED rows are
 * still the editor's money (FAILED means a send failed, not that the debt went
 * away — see lib/editor/payout.ts), so an equality filter here would erase every
 * paid job from the editor's own lifetime total the day payouts switch on.
 */
export const LIVE_EARNING_WHERE = {
  status: { not: EDITOR_EARNING_STATUS_FORFEITED },
} as const;

/**
 * Which rate table priced an accrual, so a past accrual stays explainable after
 * a rate change. Same versioning discipline as `CREDIT_RATE_VERSION`.
 */
export const EDITOR_PAY_RATE_VERSION = 3;

/**
 * ⚠️ SUPERSEDED BY V2 — RETAINED, NOT DELETED, AND NOT EDITABLE.
 *
 * $15.00/job was an agent placeholder, never an owner number (spec Q16 says so
 * explicitly). It is kept because `EditorEarning.rateVersion` records which
 * table priced each accrual: every v1 row in the database was priced at THIS
 * number, and editing the constant would silently re-price historical earnings
 * the next time anything recomputed them. Correcting a rate ADDS a version.
 */
export const EDITOR_PAY_RATE_CENTS_V1 = 1500;

/**
 * ⚠️ SUPERSEDED BY V3 (owner, 2026-08-08) — RETAINED, NOT DELETED, NOT EDITABLE.
 *
 * $2.00/job was a DECIDED DEFAULT chosen while the dollar value of a credit was
 * explicitly unknown ("the actual rate is still underdetermined — it depends on
 * the dollar value of a credit", Q16). The owner has since SET that value — "One
 * credit is $1 USD" — so the rate is now DERIVED rather than guessed. See
 * `EDITOR_PAY_RATE_CENTS_V3` below.
 *
 * Every v2 row in the database was priced at THIS number and must keep
 * reporting $2.00 forever; correcting a rate ADDS a version. The reasoning below
 * is preserved verbatim because it is the record of why $15 fell and what the
 * constraint was at the time — all of it still holds, v3 simply has a real
 * number to plug into it.
 *
 * ═══ WHY $15 COULD NOT STAND (spec Q16's own arithmetic) ═══════════════════
 * Q16: "Lower editor pay to fit 4 credits" and "Editor pay must be set low
 * enough that 4 credits is profitable." An edit costs the creator 4 credits out
 * of the SAME monthly allotment (Q1/Q16 — no separate edit balance), and Q7
 * fixes those allotments, so the maximum edits a seat can buy is arithmetic, not
 * a guess:
 *
 *     PRO = 100 credits ÷ 4 = 25 edits/month
 *     MAX = 500 credits ÷ 4 = 125 edits/month
 *
 * (Those were the Q7 allotments. They were RE-DERIVED on 2026-08-08 to PRO 90 /
 * MAX 190 — see lib/credits/plans.ts — which makes the ceilings 22.5 and 47.5
 * edits/month. The Q16 argument below is preserved with its ORIGINAL figures
 * because it is a record of why $15 was rejected, not a live calculation; the
 * live one is re-run against the current allotments in pay-rate.test.ts.)
 *
 * At $15/job that is 25 × $15 = **$375** and 125 × $15 = **$1,875** of editor
 * cost PER SEAT PER MONTH — untenable unless plan prices exceed those figures,
 * which they do not. The constraint Q16 states is
 * `rate < (plan price ÷ max edits per month)`, with margin.
 *
 * ═══ WHY $2.00, GIVEN THE PRICE IS UNKNOWN ═════════════════════════════════
 * Q16 is explicit that the RATE IS STILL UNDERDETERMINED — it depends on the
 * dollar value of a credit, which depends on plan pricing, which is not
 * specified. The owner has not answered and has declined to be asked again, so
 * this is a DECIDED DEFAULT rather than a derived number, and it is recorded as
 * such (see `docs/plans/ripple-v2-spec-decisions.md`, Q16, "DECIDED (agent,
 * 2026-07-31)"). $2.00 caps worst-case editor cost at $50/seat/month (PRO) and
 * $250/seat/month (MAX) — a 7.5× reduction that leaves headroom under any plan
 * price the owner is plausibly considering, while staying a round, explainable
 * number rather than a false-precision figure derived from a price nobody has
 * set.
 *
 * ⚠️ THE RISK Q16 STATES AND THE OWNER ACCEPTED, RESTATED HERE BECAUSE IT LANDS
 * ON THIS CONSTANT: with 2 editors in production, a rate low enough to fit
 * inside 4 credits may not attract claims, and an unclaimed job just times out
 * and auto-refunds (Q14) — i.e. the feature quietly does nothing. Claim rate is
 * the leading indicator to watch, and this constant is the dial to turn. Any
 * margin claim remains UNVERIFIED until plan pricing exists.
 */
export const EDITOR_PAY_RATE_CENTS_V2 = 200;

/**
 * THE CURRENT RATE — **3.5 credits = $3.50 per delivered edit**, in whole cents.
 *
 * ═══ THE OWNER'S TWO SENTENCES, AND WHAT THEY DECIDE ═══════════════════════
 * 2026-08-08, verbatim:
 *   1. *"look at the credit system, it should cost 4 credits to edit and ripple
 *      takes a .50 credit cut."*
 *   2. *"when the user pays it should just give 3.5 credits per vid it doesnt
 *      have to send .5 credits to the platform I dont think right?"*
 *   3. *"Editor should get credits and then the credits can be withdrawn as
 *      money. One credit is $1 USD."*
 *
 * Together those fix every number in the edit economy:
 *
 *     creator is charged   4    credits = $4.00   (unchanged — rates.ts V1)
 *     editor accrues       3.5  credits = $3.50   ← THIS CONSTANT
 *     Ripple retains       0.5  credits = $0.50   (the DIFFERENCE, see below)
 *
 * ═══ ⛔ THE 0.50 IS NOT A TRANSFER, AND MUST NEVER BECOME ONE ══════════════
 * Sentence 2 is an explicit instruction: nothing is SENT to a platform account.
 * Ripple keeps its half-credit by NOT PAYING IT OUT. So there is deliberately:
 *   - NO platform CreditAccount, and no house account of any kind;
 *   - NO second CreditLedgerEntry, no "platform cut" row, no `rippleCut` field;
 *   - NO second rate on the debit side.
 * The creator's ledger sees ONE integer debit of 4 credits, exactly as it always
 * has. `rippleRetainedCentsPerEdit()` below computes the margin as a
 * SUBTRACTION when a human wants to see it, and writes nothing anywhere. A
 * credit that goes nowhere must not be recorded as if it went somewhere.
 *
 * ═══ WHY THIS NEEDS NO FRACTIONAL-CREDIT TYPE ══════════════════════════════
 * 3.5 credits is the only fractional quantity in the design, and at $1/credit it
 * is EXACTLY 350 cents. A cent already IS a credit's subunit (1/100), so the
 * existing `Int` cents column expresses it precisely: no fixed-point type, no
 * rounding rule, no remainder to allocate, no float. The rate table's
 * integer-only contract ("always a positive integer") is untouched, because the
 * fraction never appears as a RATE — the creator is still charged 4 whole
 * credits.
 *
 * If a future rate is NOT expressible in whole cents, the rule is stated once,
 * here: round the EDITOR's share DOWN to a whole cent and let **Ripple absorb
 * the remainder**, because Ripple's take is defined as whatever is left after
 * the editor is credited. Never "whoever". No such rate exists today and nothing
 * in this module divides.
 *
 * ═══ 350 IS A FROZEN LITERAL, NOT `creditsToCents(3.5)` ════════════════════
 * It must NOT be computed from `priceCredits("EDIT")` or from `CREDIT_CENTS` at
 * runtime. A published rate that recomputes itself silently re-prices every
 * historical accrual the day a new rate table or a new credit value lands —
 * which is the single failure this whole versioning scheme exists to prevent.
 * The derivation is pinned in a TEST instead (lib/editor/__tests__/pay-rate.
 * test.ts), so changing the edit price or the credit's cash value turns that
 * test RED and forces a deliberate v4 rather than mutating history.
 *
 * ═══ ⚠️ WHAT THIS DOES *NOT* SETTLE — THE MARGIN IS STILL UNVERIFIED ═══════
 * Q16's constraint is `rate < (plan price ÷ max edits per month)`. With a credit
 * worth $1:
 *     PRO  =  90 credits/mo =  $90 face value = 22.5 edits × $3.50 =  $78.75
 *     MAX  = 190 credits/mo = $190 face value = 47.5 edits × $3.50 = $166.25
 * (2026-08-08 allotments. They were SIZED against exactly this worst case — see
 * lib/credits/plans.ts — so the headroom is deliberate, and the bundled boosted
 * campaigns come out FIRST because they are cost the plan carries whether or not
 * a credit is spent:
 *     PRO  $149 − $25 (1 boosted) −  $78.75 = $45  → a 30% FLOOR
 *     MAX  $349 − $75 (3 boosted) − $166.25 = $108 → a 31% FLOOR
 * i.e. the margin is no longer merely "positive" — it has a floor the owner
 * chose. The 12.5%-of-credits-spent-on-editing figure below is still the right
 * way to read the EDIT action on its own.)
 * i.e. the editing margin is 12.5% OF THE CREDITS SPENT ON EDITING — but only if
 * a credit is actually SOLD for $1. Plan prices and credit-pack prices live in
 * Stripe (see lib/credits/packs.ts, which deliberately stores price IDs and not
 * amounts), so NOTHING IN THIS REPO CAN VERIFY IT. If PRO sells for less than
 * $100/month, credits go out below face value and this margin is illusory.
 * Flagged for the owner; see docs/plans/ripple-v2-spec-decisions.md.
 *
 * ⚠️ The Q16 claim-rate risk still stands, but the dial moved the RIGHT way:
 * $3.50 is 75% more than the $2.00 default it replaces, so a rate too low to
 * attract Ripple's 2 editors is now less likely, not more.
 */
/**
 * Price one delivered job, in whole cents.
 *
 * Every historical version stays answerable forever: an accrual recorded under
 * v1 must keep reporting $15.00, because that is what it was worth when it was
 * earned. Re-pricing history is how an earnings report stops reconciling with
 * what was actually promised.
 */
export function editorPayCents(
  version: number = EDITOR_PAY_RATE_VERSION,
): number {
  if (version === 1) return EDITOR_PAY_RATE_CENTS_V1;
  if (version === 2) return EDITOR_PAY_RATE_CENTS_V2;
  if (version === 3) return EDITOR_PAY_RATE_CENTS_V3;
  // Fails CLOSED: an unknown version is never silently free.
  throw new Error(`editorPayCents: unknown EDITOR_PAY_RATE_VERSION ${version}`);
}

/**
 * The same accrual expressed in CREDITS, as a display string: `"3.50"`.
 *
 * The owner talks in credits ("3.5 credits per vid"), the ledger and the payout
 * rail talk in cents, and `CREDIT_CENTS` is the single named bridge. This
 * formats through it with integer arithmetic so a UI never has to divide by 100
 * itself and never has to know the exchange rate.
 */
export function editorPayCreditsLabel(
  version: number = EDITOR_PAY_RATE_VERSION,
): string {
  return formatCredits(editorPayCents(version));
}

/**
 * ⛔ RIPPLE'S RETAINED MARGIN ON ONE EDIT — **DERIVED, NEVER STORED, NEVER MOVED.**
 *
 * Owner, 2026-08-08: *"it doesnt have to send .5 credits to the platform"*. So
 * this is a SUBTRACTION performed on demand for a human or an admin report:
 *
 *     what the creator paid  −  what the editor accrued
 *
 * and it is the ONLY definition of the cut in the codebase. It writes nothing,
 * posts nothing, and has no account behind it. Ripple retains the difference by
 * never paying it out — there is no third party to this transaction.
 *
 * ⚠️ BOTH VERSIONS MUST BE PASSED TO REPRODUCE A HISTORICAL MARGIN. The charge
 * side is versioned by `CreditLedgerEntry.rateVersion` and the pay side by
 * `EditorEarning.rateVersion`; they move independently, so a margin computed
 * from today's defaults is today's margin, not the one that applied to a row
 * accrued last year. Pass the row's OWN stamps.
 *
 * Can be NEGATIVE if a future pay rate is ever set above the charge — that is a
 * loss, and it is returned honestly rather than clamped to 0, because a silently
 * floored margin is how an unprofitable rate hides.
 */
export function rippleRetainedCentsPerEdit(
  payRateVersion: number = EDITOR_PAY_RATE_VERSION,
  // Defaulted EXPLICITLY rather than left `undefined` and relying on
  // `priceCredits`'s own default: since rate table v2, pricing at anything other
  // than the current version requires an EXPLICIT version argument (so a retired
  // action like `POST` cannot be reached by accident). Behaviour is identical —
  // this is the value `priceCredits` was already falling back to.
  creditRateVersion: number = CREDIT_RATE_VERSION,
): number {
  const chargedCredits = priceCredits("EDIT", 1, creditRateVersion);
  return chargedCredits * CREDIT_CENTS - editorPayCents(payRateVersion);
}

/**
 * Guard for the future payout unit. Throws while payouts are off, so a payout
 * rail added later cannot run without deliberately removing this call.
 *
 * Nothing in THIS unit calls it — there is no payout path to guard. It exists as
 * a greppable seam.
 */
export function assertPayoutsDisabled(context: string): void {
  if (!EDITOR_PAYOUTS_ENABLED) return;
  throw new Error(
    `${context}: editor payouts are enabled but no reviewed payout rail exists. ` +
      `EDITOR_PAYOUTS_ENABLED must stay false until the payout unit ships.`,
  );
}

export interface RecordEditorEarningResult {
  /** False when an accrual already existed for this request (a retry). */
  readonly created: boolean;
  readonly earningId: string | null;
  readonly amountCents: number;
}

/**
 * Accrue one editor's pay for one CLAIMED request. RECORD ONLY.
 *
 * ═══ ⚠️ "PAID ON REQUEST" MEANS PAID AT **CLAIM**, AND THAT IS NOT A FUDGE ══
 * Owner, 2026-08-15, verbatim: *"for editor switch to paid on request not on
 * delivery"*.
 *
 * A REQUEST — the moment the creator submits — is PHYSICALLY UNREACHABLE as a
 * mint point, and the reason is structural rather than a matter of taste:
 * `EditorEarning.editorUserId` is NOT NULL with an FK to `User`, and at request
 * time THERE IS NO EDITOR. The request sits AVAILABLE in a pool that any editor
 * in scope may take, and which editor takes it is not decided — that is the
 * whole point of a first-to-claim marketplace (Q12.2). There is nobody to pay,
 * and inventing a placeholder editor to satisfy the column would put a fake name
 * on a money row.
 *
 * So the EARLIEST REACHABLE MINT is the CLAIM — the first instant at which the
 * question "which editor is owed this?" has an answer — and that is where it is.
 * The owner's intent is fully served: the editor is paid for TAKING the job, not
 * for satisfying the creator, which is exactly the contingency he removed
 * ("if the creator doesnt approve, no revision, nothing just leave it open,
 * editor got paid anyway").
 *
 * Called INSIDE the claim transaction so "claimed" and "earned" commit together
 * — a crash between them cannot leave a claimed job that owes nothing, or an
 * accrual for a claim that rolled back.
 *
 * ═══ IDEMPOTENCY, AND WHY IT STILL HOLDS AFTER THE UNIQUE WAS NARROWED ═════
 * A duplicate is a no-op, NOT an error: the claim CAS may legitimately be
 * retried, and an accrual that already exists is the correct end state. ⚠️ It is
 * resolved by `ON CONFLICT DO NOTHING` INSIDE the statement, never by catching
 * P2002 — see the comment in the body for the delivery this cost when it was a
 * try/catch. The constraint behind that P2002 is now the PARTIAL unique
 * (`EditorEarning_editRequestId_live_key`, `WHERE forfeitedAt IS NULL`) rather
 * than a plain one — see `EditorEarning.editRequestId` in schema.prisma. The
 * behaviour a caller sees is unchanged, and the narrowing is what lets a
 * REPLACEMENT editor be genuinely paid after the first one forfeited, instead of
 * silently working for nothing.
 */
export async function recordEditorEarningInTx(
  tx: Prisma.TransactionClient,
  input: {
    editorUserId: string;
    editRequestId: string;
    rateVersion?: number;
  },
): Promise<RecordEditorEarningResult> {
  const request = await tx.editRequest.findUnique({
    where: { id: input.editRequestId },
    select: { brandId: true, videoCount: true },
  });
  if (
    await isOrgStaffRipplePaySkippedInTx(
      tx,
      input.editorUserId,
      request?.brandId ?? null,
    )
  ) {
    return { created: false, earningId: null, amountCents: 0 };
  }

  const rateVersion = input.rateVersion ?? EDITOR_PAY_RATE_VERSION;
  const amountCents = editorPayCents(rateVersion) * (request?.videoCount ?? 1);

  // ═══ ⛔ `createMany({ skipDuplicates })`, NEVER `create()` IN A try/catch ══
  // This used to be `try { tx.editorEarning.create(...) } catch (P2002) {
  // return created:false }`, and the docblock above still describes that as a
  // harmless no-op. IN JAVASCRIPT IT IS. IN POSTGRES IT IS NOT: a statement
  // that raises inside a transaction ABORTS THE WHOLE TRANSACTION, and every
  // later statement fails with "current transaction is aborted". Catching the
  // error in JS does not un-abort it. So the catch returned cleanly, the
  // caller carried on, and the COMMIT silently rolled everything back.
  //
  // It cost a real, complete delivery. `deliverEditRequest` flips the request
  // to DELIVERED and calls this inside ONE transaction. Since earnings mint at
  // CLAIM (see the header), the row ALWAYS already exists by delivery time —
  // so EVERY marketplace delivery hit the duplicate, poisoned its own
  // transaction, and rolled the flip back. The editor uploaded 238 MB, the
  // creator got a "Your edited video is ready" notification (best-effort, sent
  // OUTSIDE the transaction, so it survived), and the job stayed CLAIMED
  // forever. Reported 2026-08-27: *"I delivered it but then on creator side it
  // just shows this"* — the creator screen was telling the truth.
  //
  // `createMany({ skipDuplicates: true })` emits `ON CONFLICT DO NOTHING`, so
  // the duplicate is resolved BY POSTGRES inside the statement and nothing
  // raises. It is not a target-less swallow of everything either: ON CONFLICT
  // covers unique and exclusion constraints only, so a broken FK or a violated
  // status CHECK still throws, which is what we want.
  const inserted = await tx.editorEarning.createMany({
    data: [
      {
        editorUserId: input.editorUserId,
        editRequestId: input.editRequestId,
        amountCents,
        rateVersion,
        // Never anything else. See the header and the DB CHECK.
        status: EDITOR_EARNING_STATUS_RECORDED,
      },
    ],
    skipDuplicates: true,
  });

  if (inserted.count === 0) {
    // Already accrued — the idempotent path. Same answer the old catch gave,
    // reached without ever poisoning the transaction.
    return { created: false, earningId: null, amountCents };
  }

  // `createMany` cannot return the id, and callers use it. One extra SELECT on
  // the CREATE path only; the duplicate path returns above and pays nothing.
  const row = await tx.editorEarning.findFirstOrThrow({
    where: { editRequestId: input.editRequestId, ...LIVE_EARNING_WHERE },
    select: { id: true },
  });
  return { created: true, earningId: row.id, amountCents };
}

export interface ForfeitEditorEarningResult {
  /** False when there was no live accrual to lose (never claimed, already lost). */
  readonly forfeited: boolean;
  /** The editor who lost it, so the caller can notify them. Null when none. */
  readonly editorUserId: string | null;
  readonly amountCents: number;
}

/**
 * ⛔ TAKE BACK ONE EDITOR'S PAY FOR ONE JOB. The ONLY way an accrual is ever
 * un-owed, and the only writer of `FORFEITED` anywhere in the repo.
 *
 * ═══ IT IS AN UPDATE, NEVER A DELETE ═══════════════════════════════════════
 * The row survives with its editor, its amount, its rate version and its
 * original `recordedAt` intact, plus three new stamps saying when it was lost,
 * why, and by whose action. The FK stays `onDelete: Restrict` and nothing here
 * removes anything — "deleting a request that owes an editor money should FAIL
 * LOUDLY, not silently erase the debt" applies just as much to the debt being
 * cancelled as to the request being dropped.
 *
 * ═══ ⛔ A **PAID** EARNING CAN NEVER BE FORFEITED ══════════════════════════
 * If the money has already left, it is gone; no application state change can
 * bring it back, and pretending otherwise would put a number on a dashboard that
 * no bank statement agrees with. So the compare-and-set is guarded on
 * `status: RECORDED`: a PAID (or FAILED, or already-FORFEITED) row matches ZERO
 * rows and this returns `forfeited: false`. The caller decides what that means
 * for its own transition — see `releaseEditRequestByEditor` and
 * `repoolLateEditRequest`, which REFUSE outright rather than re-pool a job whose
 * accrual they could not reclaim, because re-pooling it would strand the next
 * editor at zero.
 *
 * The database enforces the same rule independently
 * (`EditorEarning_forfeit_never_paid`), so it holds against raw SQL too.
 *
 * ⚠️ IT IS A COMPARE-AND-SET, NOT A READ-THEN-WRITE. Two concurrent forfeits (a
 * creator's late-refund racing the sweep's auto-refund) both aim at one row;
 * exactly one matches and the loser is told `forfeited: false`, so a caller can
 * never double-count a single loss.
 *
 * ⚠️ TAKES A TRANSACTION CLIENT. The forfeit and the state transition that
 * causes it MUST commit together, or a crash between them leaves a job back in
 * the pool with the old editor still holding the money — which is the exact
 * double-pay this whole model has to prevent.
 */
export async function forfeitEditorEarningInTx(
  tx: Prisma.TransactionClient,
  input: {
    editRequestId: string;
    reason: EditorForfeitReason;
    /** The human who caused it, or NULL when the sweep did (LATE_AUTO_REFUND). */
    actorUserId: string | null;
    now?: Date;
  },
): Promise<ForfeitEditorEarningResult> {
  const live = await tx.editorEarning.findFirst({
    where: { editRequestId: input.editRequestId, ...LIVE_EARNING_WHERE },
    select: { id: true, editorUserId: true, amountCents: true, status: true },
  });
  // Nothing live, or live-but-already-PAID: either way there is nothing this
  // function may take. Reported honestly rather than thrown — "no accrual" is a
  // normal state (an unclaimed job has never had one).
  if (!live || live.status !== EDITOR_EARNING_STATUS_RECORDED) {
    return { forfeited: false, editorUserId: null, amountCents: 0 };
  }

  const flip = await tx.editorEarning.updateMany({
    // The FULL prior state, including the status — see the CAS note above.
    where: { id: live.id, status: EDITOR_EARNING_STATUS_RECORDED },
    data: {
      status: EDITOR_EARNING_STATUS_FORFEITED,
      // Written in the SAME statement as the status. The DB CHECK
      // `EditorEarning_forfeit_coherent` rejects the row if they ever come apart.
      forfeitedAt: input.now ?? new Date(),
      forfeitReason: input.reason,
      forfeitedByUserId: input.actorUserId,
    },
  });
  if (flip.count === 0) {
    return { forfeited: false, editorUserId: null, amountCents: 0 };
  }
  return {
    forfeited: true,
    editorUserId: live.editorUserId,
    amountCents: live.amountCents,
  };
}

/**
 * Read-only earnings summary for an editor's own dashboard.
 *
 * MONEY-VISIBLE BUT MONEY-FREE IN EFFECT: it reports what has been RECORDED so
 * an editor can see what they have accrued. It is scoped to the editor's OWN
 * rows — the standing rule that "an editor never sees another org's or another
 * student's data, earnings, or pay" (lib/editor/auth.ts) still holds.
 *
 * ⚠️ FORFEITED ROWS ARE EXCLUDED. They are money the editor no longer has, and
 * `getEditorWithdrawalSummary` already refuses to let them be withdrawn — a
 * total that counted them would tell an editor they have earned an amount the
 * payout page then declines to pay, which is the worst possible way to find out.
 */
export async function getEditorEarningsSummary(
  editorUserId: string,
  client: PrismaOrTx = prisma,
): Promise<{
  totalCents: number;
  /** The SAME total in credits, formatted: 350 cents -> "3.50". */
  totalCredits: string;
  jobCount: number;
  paidOut: false;
}> {
  const agg = await client.editorEarning.aggregate({
    where: { editorUserId, ...LIVE_EARNING_WHERE },
    _sum: { amountCents: true },
    _count: { _all: true },
  });
  const totalCents = agg._sum.amountCents ?? 0;
  return {
    totalCents,
    // Not a second stored figure — the same cents through the one named
    // conversion, because the owner (and the editor) think in credits.
    totalCredits: formatCredits(totalCents),
    jobCount: agg._count._all,
    // Always false in this unit — nothing has been or can be paid.
    paidOut: false,
  };
}

/**
 * Same total as `getEditorEarningsSummary`, scoped to a `since` window —
 * for a PERIOD figure (the dashboard's "Earned (30d)" tile) rather than the
 * lifetime total. One aggregation, reusable by every windowed caller, so a
 * second hand-rolled sum over `EditorEarning` never has a chance to disagree
 * with this one.
 */
export async function getEditorEarningsTotalSince(
  editorUserId: string,
  since: Date,
  client: PrismaOrTx = prisma,
): Promise<number> {
  const agg = await client.editorEarning.aggregate({
    // Forfeited rows excluded — same reason as the lifetime summary above.
    where: { editorUserId, recordedAt: { gte: since }, ...LIVE_EARNING_WHERE },
    _sum: { amountCents: true },
  });
  return agg._sum.amountCents ?? 0;
}

/** One UTC day of accrued editor pay. Whole cents — never a float for money. */
export interface EditorEarningsPoint {
  /** "YYYY-MM-DD" (UTC), the same day-key vocabulary the edit trend uses. */
  date: string;
  cents: number;
}

export interface EditorEarningsSeries {
  /**
   * Total for the window. This is the SUM OF `points`, computed from it — not
   * a second aggregate that happens to match. See the docblock below.
   */
  totalCents: number;
  points: EditorEarningsPoint[];
}

/**
 * Editor pay accrued since `since`, as a daily series PLUS its total.
 *
 * ═══ WHY ONE FUNCTION AND NOT TWO ══════════════════════════════════════════
 * The dashboard shows this money twice — the "Earned (period)" tile and the
 * earnings chart. Backing them with `getEditorEarningsTotalSince` (a SQL SUM)
 * and a separate bucketing query would be two aggregations over one quantity,
 * and they can drift: a row `recordedAt` outside the day-key span (a
 * future-dated stamp, a clock-skewed worker) counts in the SUM and lands in no
 * bucket, so the tile reads more than the chart adds up to and nothing is
 * obviously wrong.
 *
 * So the series is authoritative and the total is DERIVED from it. Every row is
 * placed in a bucket — out-of-span stamps clamp to the nearest edge day rather
 * than vanishing — and `totalCents` is then the sum of the rendered bars. The
 * tile is arithmetically the chart's total, by construction, not by agreement.
 *
 * `getEditorEarningsTotalSince` stays for GET /api/editor/performance, which
 * has no chart to keep in step.
 */
export async function getEditorEarningsSeriesSince(
  editorUserId: string,
  since: Date,
  client: PrismaOrTx = prisma,
): Promise<EditorEarningsSeries> {
  const rows = await client.editorEarning.findMany({
    // Forfeited rows excluded, so the chart and the tile both report money the
    // editor can actually withdraw. The tile is derived from these points (see
    // the docblock), so filtering here filters both — by construction.
    where: { editorUserId, recordedAt: { gte: since }, ...LIVE_EARNING_WHERE },
    select: { amountCents: true, recordedAt: true },
  });

  const keys = dayKeysInWindow(since);
  if (keys.length === 0) {
    // `since` is always in the past in practice; if it ever is not, report an
    // empty series honestly rather than inventing a bucket to hold the money.
    return { totalCents: 0, points: [] };
  }

  const byDay = new Map<string, number>(keys.map((k) => [k, 0]));
  const first = keys[0];
  const last = keys[keys.length - 1];

  for (const row of rows) {
    const key = toDateKey(row.recordedAt);
    // Clamp, never drop: money that is in the window's SUM must be in one of
    // the window's bars, or the two disagree.
    const bucket = byDay.has(key) ? key : key < first ? first : last;
    byDay.set(bucket, (byDay.get(bucket) ?? 0) + row.amountCents);
  }

  const points = keys.map((date) => ({ date, cents: byDay.get(date) ?? 0 }));
  return {
    totalCents: points.reduce((sum, p) => sum + p.cents, 0),
    points,
  };
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: string }).code === "P2002"
  );
}
