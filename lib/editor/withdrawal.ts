/**
 * lib/editor/withdrawal.ts — AN EDITOR ASKS TO BE PAID. NOTHING HERE PAYS THEM.
 *
 * Owner, 2026-08-09, verbatim: *"dont make it automatically then just have it
 * send a notification to my email, have them input their paypal email though"*.
 * Earlier the same day: *"minimum threshold is 10 credits"*.
 *
 * ═══ ⛔ THE MOST IMPORTANT PROPERTY OF THIS FILE IS WHAT IT DOES NOT DO ════
 * It does not call a payment provider. It does not import `./payout.ts`, and
 * `sendEditorPayout` gains NO caller from this lane — it still has exactly the
 * one admin caller it had before (`app/api/admin/editor-earnings`). It does not
 * import anything under `lib/escrow`, does not read `PAYMENT_MODE`, and does
 * not write a `Payment` / `PaymentTransaction` / `EscrowLedgerEntry` row.
 * `lib/editor/__tests__/withdrawal-moves-no-money.test.ts` asserts every one of
 * those structurally, and would go red on a two-line "just send it here" edit.
 *
 * The owner's earlier ask WAS an auto-send. He withdrew it the same day. The
 * kill switch (`EDITOR_PAYOUT_ENABLED`, fail-closed) and the payout rail are
 * therefore left EXACTLY as they were: written, tested, disabled.
 *
 * ═══ ⛔ IT ALSO DOES NOT WRITE `EditorEarning` ═════════════════════════════
 * `payout-write-ownership.test.ts` reserves that table to two modules (the
 * accrual path and the payout rail) and this is neither. So the withdrawable
 * balance is DERIVED rather than claimed:
 *
 *     available = Σ(RECORDED earnings) − Σ(SETTLED request amounts)
 *
 * ⚠️ AN OPEN (`REQUESTED`) ROW NO LONGER SUBTRACTS — owner, 2026-08-28,
 * verbatim: *"it shoudlnt reduce the blaance they have until I have approved
 * the payout on discord"*. Until then the derivation also subtracted every
 * REQUESTED amount, and an editor who asked for their whole balance watched it
 * read $0.00 while nobody had paid them anything.
 *
 * ⛔ WHAT NOW STOPS A DOUBLE-SPEND, SINCE THE SUBTRACTION NO LONGER DOES.
 * `EditorWithdrawalRequest_one_open_per_editor_idx` — a PARTIAL UNIQUE INDEX on
 * (editorUserId) WHERE status = 'REQUESTED', in the DATABASE (see
 * prisma/migrations/20260811120000_…/migration.sql and
 * `withdrawal-schema-consistency.test.ts`). It means AT MOST ONE open row can
 * exist per editor, ever, however the callers interleave. So:
 *   · with an open request, no second request can be inserted at all — the
 *     ceiling is never consulted, and `requestEditorWithdrawal` refuses
 *     ALREADY_OPEN before it even parses an amount;
 *   · with no open request, Σ(REQUESTED) is zero by definition, so dropping it
 *     from the derivation changes nothing about the ceiling that is actually
 *     enforced.
 * The two partials the owner asked for (2026-08-14) are therefore still safe:
 * they are SEQUENTIAL, and the first must reach SETTLED (subtracts forever) or
 * CANCELLED (releases) before the second can exist.
 *
 * ⛔ THAT INDEX IS NOW THE WHOLE INVARIANT. Dropping it to allow N open
 * requests is no longer "a migration we chose not to take" — it is a
 * double-spend, because N open rows would each be measured against a balance
 * none of them reduces. If N-at-a-time is ever wanted, the subtraction has to
 * come back in the same change.
 *
 * A CANCELLED request drops out of the subtraction, which is exactly what
 * "release the money" has to mean when no rows were claimed. `Math.max(0, …)`
 * floors it, because an earning can leave the RECORDED pool underneath a
 * SETTLED request (an admin paying it through the separate, flag-gated admin
 * path) and a negative balance must read as "nothing available", never as a
 * credit.
 *
 * ⛔ CORRECTED 2026-08-28 — THIS DOCBLOCK USED TO CLAIM THAT NOTHING MOVES AN
 * `EditorEarning` OUT OF RECORDED BEHIND THIS LANE'S BACK EXCEPT THE FLAG-GATED
 * ADMIN PAYOUT PATH. THAT WAS NEVER TRUE, AND BELIEVING IT COST REAL CASH.
 * Since 2026-08-15 an accrual is minted at CLAIM and FORFEITED when the editor
 * RELEASES the job (`forfeitEditorEarningInTx`, lib/editor/earnings.ts — an
 * allowed writer, so the write-ownership guard never fired). So the balance can
 * legitimately FALL between the moment a request is created and the moment the
 * owner settles it, entirely under the editor's own control:
 *
 *     claim 4 jobs → $14 accrues → request $14 (ceiling passes) →
 *     release all 4 → accruals FORFEITED → balance $0 → owner marks paid → $14
 *     leaves a human's PayPal for zero delivered edits.
 *
 * THE CEILING IS THEREFORE CHECKED TWICE: once at CREATE (`requestEditorWithdrawal`)
 * and again at SETTLE (`settleEditorWithdrawalRequest`, refusal `BALANCE_FELL`).
 * A create-time check alone is a check of a number that has not stopped moving.
 * Both settle doors — `/paid` and app/api/admin/editor-withdrawals — go through
 * that ONE function, so neither can be fixed without the other.
 *
 * ═══ THE LIFECYCLE, IN FULL ════════════════════════════════════════════════
 *   REQUESTED  the editor asked. The owner is pinged in Discord AND emailed
 *              (`./withdrawal-notify`). The balance is UNTOUCHED — the money is
 *              still theirs until the owner approves it. What stops the same
 *              money being asked for twice is the one-open-request index, not a
 *              subtraction. `pendingCents` says how much is awaiting approval.
 *   SETTLED    the OWNER says he PayPal'd it, by hand, and marked it. Terminal.
 *              The commitment stays subtracted forever, which is what stops the
 *              money being requested again.
 *   CANCELLED  nobody paid. Terminal. The commitment is released and the money
 *              becomes available again.
 *
 * ⚠️ SETTLED DOES **NOT** FLIP THE UNDERLYING `EditorEarning` ROWS TO `PAID`,
 * and that is a schema fact, not an omission of effort. `EditorEarning`'s
 * `EditorEarning_paid_requires_provenance` CHECK requires a NON-NULL
 * `payoutProviderId` on any PAID row, and `EditorEarning_payoutProviderId_key`
 * is UNIQUE — so ONE hand-made PayPal reference cannot legally stamp the N
 * earnings a single withdrawal covers. Making that flip possible needs a
 * deliberate constraint change (see the migration header and the unit report);
 * inventing one here would have meant either fabricating N fake provider
 * references or dropping a uniqueness guarantee that exists to stop double
 * payment. Until then the earnings stay RECORDED and the withdrawal row is the
 * record that the editor was paid.
 *
 * ═══ THE TAX CERTIFICATE IS A SECOND, EQUALLY HARD GATE ════════════════════
 * Owner, 2026-08-09: *"can I just send them a form through ripple and they have
 * to fill it out and reupload it into ripple and we're good"*.
 *
 * A W-8BEN documents that a payment was correctly treated AT THE TIME IT WAS
 * MADE, so it is worth almost nothing collected afterwards. The refusal
 * therefore sits HERE, in the same shape as the owner's 10-credit floor —
 * `NO_TAX_FORM`, naming exactly what is missing — and not in a banner an editor
 * can scroll past. The created row SNAPSHOTS the certificate's id, so years
 * later "which form was on file when this was paid?" has one answer, and
 * `EditorWithdrawalRequest.taxFormId` is NOT NULL so the database says the same
 * thing the handler does.
 *
 * ⛔ NO TAX POSITION IS TAKEN ANYWHERE IN THIS FILE. No withholding, no
 * year-to-date accumulator, no 1099 — see lib/editor/tax-form.ts.
 *
 * ═══ THE DISCORD MEMBERSHIP GATE IS THE THIRD, EQUALLY HARD ONE ════════════
 * Owner, 2026-08-14: *"the editor should be forced to join the discord … only
 * if theyre on the discord they should be able to be paid out"*.
 *
 * Same shape as the other two: a REFUSAL that sits beside them, not a banner an
 * editor scrolls past. The check itself is NOT written here — it is
 * `lib/discord/payout-gate.ts`, which calls the ONE membership check this repo
 * has (`checkDiscordMembershipForUser`). No second implementation, no cache.
 *
 * ⚠️ THE RULE IS THE SAME PREDICATE ONBOARDING USES, AND THAT IS THE FIX
 * (2026-08-15). `editorDiscordRequirement` (lib/editor/onboarding.ts) is read
 * by BOTH surfaces. Before it, this file refused on a raw `!discord.allowed`
 * while the roadmap decided the same step from `reason` — two predicates over
 * ONE fact, and they disagree whenever the answer is anything but "member".
 * When they disagree the roadmap reads 100% / "you're all set", the editor
 * claims work, delivers it and earns — and then this gate refuses their money
 * at the end. Real labour done, no way to be paid, discovered last.
 *
 * ⚠️ IT IS A STRUCTURAL DEFECT, NOT A CONFIGURATION ONE. It does not need an
 * unset env var (production has all five set): a 429 on our bot token, a
 * rotated token, a category id changed, or the bot removed from the guild all
 * reproduce it on a fully-configured deployment. A requirement for being paid
 * must be enforced BEFORE the work or it is a trap.
 *
 * ⚠️ THREE OUTCOMES, NOT TWO, AND THE MONEY DIRECTION IS THE OPPOSITE OF THE
 * REST OF THE FEATURE:
 *   not_required  → no Discord requirement on this deployment. ALLOW.
 *   unmet         → Discord answered about this editor: no. `NO_DISCORD`.
 *   indeterminate → we could not ask (bad token, 429, outage). Everywhere else
 *                   in this feature that fails OPEN, because the cost is
 *                   somebody briefly kept from work. HERE it fails CLOSED —
 *                   cash does not move on a guess — but as `DISCORD_UNVERIFIED`
 *                   with the gate's "this is on us, your balance is untouched"
 *                   sentence and `discord.userActionable: false`, never an
 *                   accusation aimed at an editor who has in fact joined.
 *
 * ═══ THE EDITOR CHOOSES THE AMOUNT (owner 2026-08-14) ══════════════════════
 * *"also allow them to choose the amount the editor can withdrawl"*. Previously
 * the amount was ALWAYS the whole available balance and there was no input at
 * all. Now `options.amountCredits` names a partial amount and the balance is
 * only the DEFAULT.
 *
 * ⚠️ WHAT MAKES PARTIALS SAFE IS THE ONE-OPEN-REQUEST INDEX (2026-08-28). It
 * used to be the subtraction: `available` subtracted every REQUESTED amount, so
 * the next request saw a smaller figure. Since the owner asked for the balance
 * to stay whole until he approves, that half is gone, and the partials are safe
 * because they are SEQUENTIAL — the database permits exactly one open row, so
 * the second partial cannot exist until the first is SETTLED (subtracted
 * forever) or CANCELLED (released). Two partials still can no more exceed the
 * balance than one could.
 *
 * ⚠️ NO FLOATS ANYWHERE ON THE PATH. The client sends a CREDITS STRING
 * ("15.00") and `parseWithdrawalAmountCredits` turns it into whole cents with
 * integer arithmetic, refusing a third decimal place instead of rounding it —
 * silently rounding an amount somebody typed is how a payout disagrees with the
 * number the person meant.
 *
 * ⚠️ STILL ONE OPEN REQUEST AT A TIME, and that is the DATABASE's decision, not
 * a choice made here: `EditorWithdrawalRequest_one_open_per_editor_idx` is a
 * partial unique index on (editorUserId WHERE status='REQUESTED'). So an editor
 * who withdraws 15 of their 40 credits must wait for that one to be settled or
 * cancelled before asking for the other 25. Allowing N open requests would mean
 * dropping that index — a migration, deliberately not taken here, because the
 * index is also the ONLY thing that stops a double-click from emailing the
 * owner twice for the same money AND (since 2026-08-28, when an open request
 * stopped reducing the balance) the ONLY thing preventing a double-spend.
 *
 * lib-only + WORKER-SAFE: Prisma + the Discord gate (fetch). No Next imports.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
// PURE (no Prisma, no I/O). THE one place credits meet dollars — owner
// 2026-08-08, "One credit is $1 USD".
import { CREDIT_CENTS, formatCredits } from "@/lib/credits/cash-value";
import {
  assertEditorPayoutAllowed,
  type EditorPayoutDiscordGate,
} from "@/lib/discord/payout-gate";
import { getEditorPayoutAccountView } from "./payout-account";
import { getEditorTaxFormStatus, getFiledEditorTaxFormId } from "./tax-form";
// ⛳ THE SAME FUNCTION THE ONBOARDING ROADMAP READS. See its docblock — this
// import IS the fix for "onboards fine, works, earns, cannot be paid".
import { editorDiscordRequirement } from "./onboarding";

type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

/**
 * THE OWNER'S FLOOR. 2026-08-09: "minimum threshold is 10 credits", and a
 * credit is $1.00 = 100 cents (`lib/credits/cash-value.ts`), so 1000 cents.
 *
 * Derived through `CREDIT_CENTS` rather than written as the literal `1000`, so
 * the threshold stays 10 CREDITS — the unit the owner actually said — if the
 * cash value of a credit is ever revisited. It is ALSO enforced by a DB CHECK
 * (`EditorWithdrawalRequest_meets_minimum`), because a floor that only exists
 * in a handler is a floor a script walks straight past.
 */
export const EDITOR_WITHDRAWAL_MINIMUM_CREDITS = 10;
export const EDITOR_WITHDRAWAL_MINIMUM_CENTS =
  EDITOR_WITHDRAWAL_MINIMUM_CREDITS * CREDIT_CENTS;

/**
 * Parse a CREDITS amount the editor typed into whole CENTS. PURE.
 *
 * Owner, 2026-08-14: *"also allow them to choose the amount"*. This is the one
 * place a human's number becomes money, so it is deliberately strict:
 *
 *   "15"      -> 1500      "15.5"  -> 1550      "15.50"  -> 1550
 *   "10.005"  -> REFUSED (three decimal places — see below)
 *   "-5" "1e3" "  " "12,50" "Infinity" -> REFUSED
 *
 * ⚠️ NO `parseFloat`, NO `Number()`, NO `Math.round`. The whole part and the
 * fraction are read as separate INTEGER strings and combined as
 * `whole * 100 + fraction`, so the result is exact for every input the regex
 * accepts. `Number("10.005") * 100` is 1000.4999999999999 — rounding that gives
 * 1000, i.e. silently paying somebody $10.00 when they asked for $10.005. The
 * fix is to refuse the input, not to pick a rounding direction on their behalf:
 * a credit's subunit IS the cent (lib/credits/cash-value.ts), so a third
 * decimal place is not a representable amount of money in this system.
 *
 * The 9-digit cap on the whole part keeps `whole * 100` inside a safe integer
 * with room to spare; no real balance is anywhere near it, and the ceiling
 * check refuses long before it matters.
 */
export type ParsedWithdrawalAmount =
  | { readonly ok: true; readonly cents: number }
  | { readonly ok: false; readonly error: string };

const AMOUNT_CREDITS_PATTERN = /^(\d{1,9})(?:\.(\d{1,2}))?$/;

export function parseWithdrawalAmountCredits(raw: unknown): ParsedWithdrawalAmount {
  if (typeof raw !== "string") {
    return {
      ok: false,
      error: "Enter the amount you want to withdraw, in credits (for example 15.00).",
    };
  }
  const trimmed = raw.trim();
  const match = AMOUNT_CREDITS_PATTERN.exec(trimmed);
  if (!match) {
    // ⚠️ NAME THE RULE. "Invalid amount" makes somebody guess; "at most two
    // decimal places" is the entire content of the message.
    return {
      ok: false,
      error:
        `"${trimmed.slice(0, 32)}" is not an amount we can pay. Use digits with ` +
        `at most two decimal places, like 15 or 15.50 — a credit's smallest ` +
        `piece is a cent, so a third decimal place is not an amount of money.`,
    };
  }
  const whole = Number(match[1]);
  // `padEnd`, not `padStart`: ".5" is FIFTY cents, not five. Getting this
  // backwards is a 10x error on somebody's pay.
  const fraction = Number((match[2] ?? "0").padEnd(2, "0"));
  return { ok: true, cents: whole * CREDIT_CENTS + fraction };
}

/** The one open state. Everything else is terminal. */
export const EDITOR_WITHDRAWAL_OPEN_STATUS = "REQUESTED" as const;
/** The owner paid it by hand and said so. NOT the same word as an earning's. */
export const EDITOR_WITHDRAWAL_SETTLED_STATUS = "SETTLED" as const;
export const EDITOR_WITHDRAWAL_CANCELLED_STATUS = "CANCELLED" as const;

/**
 * The statuses whose amount is still COMMITTED against the editor's balance.
 * SETTLED stays here forever: the money left, so it must never become
 * withdrawable again.
 */
export const EDITOR_WITHDRAWAL_COMMITTED_STATUSES = [
  EDITOR_WITHDRAWAL_OPEN_STATUS,
  EDITOR_WITHDRAWAL_SETTLED_STATUS,
] as const;

/**
 * ═══ WHAT THE HUMAN READS — owner 2026-08-14 ═══════════════════════════════
 * Verbatim: *"when they hit request turn it to pending until I've done a slash
 * paid command in the discord channel with the editor or on the admin panel
 * I've switched the status to paid"*.
 *
 * ⚠️ THE OWNER IS DESCRIBING LABELS, NOT NEW STATES. The stored values are and
 * stay `REQUESTED` / `SETTLED` / `CANCELLED`: `status` is bounded by the CHECK
 * `EditorWithdrawalRequest_status_allowed`, so renaming them is a MIGRATION,
 * and a migration to rename two strings buys nothing — the owner wants to read
 * "Pending" and "Paid", not to store them.
 *
 * So the mapping lives HERE, once, and every surface reads it: the editor's
 * card, the admin queue, and the `/paid` reply. Three places rendering their
 * own word for the same row is exactly how the editor's screen and the owner's
 * screen come to disagree about whether somebody has been paid.
 *
 * ⚠️ "Paid" MEANS "THE OWNER SAYS HE SENT IT". It is a human's claim, not
 * provider-verified provenance, and it does NOT flip the underlying
 * `EditorEarning` rows — see the header.
 */
export const EDITOR_WITHDRAWAL_STATUS_LABELS: Readonly<Record<string, string>> = {
  [EDITOR_WITHDRAWAL_OPEN_STATUS]: "Pending",
  [EDITOR_WITHDRAWAL_SETTLED_STATUS]: "Paid",
  [EDITOR_WITHDRAWAL_CANCELLED_STATUS]: "Cancelled",
};

/**
 * The human label for a stored status. An UNKNOWN value returns itself rather
 * than "Unknown": if a fourth state ever reaches this function the screen
 * should show what the database actually holds, not hide it behind a word.
 */
export function editorWithdrawalStatusLabel(status: string): string {
  return EDITOR_WITHDRAWAL_STATUS_LABELS[status] ?? status;
}

/** What a client may know about one request. NEVER the encrypted address. */
export interface EditorWithdrawalRequestView {
  readonly id: string;
  /** The editor this row belongs to. Never leaked to a browser as-is — the
   *  editor-facing route serialises an explicit field whitelist that omits
   *  it (it is their own id anyway); the admin route uses it to know WHO a
   *  settle/cancel notification goes to. */
  readonly editorUserId: string;
  readonly amountCents: number;
  /** The SAME figure in credits: 1050 cents -> "10.50". */
  readonly amountCredits: string;
  readonly status: string;
  readonly paypalEmailMasked: string;
  readonly requestedAt: Date;
  readonly settledAt: Date | null;
  readonly cancelledAt: Date | null;
  /** Set only on a CANCELLED row. The owner's free-text reason, if he gave one. */
  readonly cancelReason: string | null;
}

export interface EditorWithdrawalSummary {
  /** Everything RECORDED for this editor, paid or not. */
  readonly recordedCents: number;
  /** Already asked for (open) or already paid by hand (settled). */
  readonly committedCents: number;
  /**
   * Asked for and AWAITING THE OWNER'S APPROVAL. At most one open request can
   * exist (the partial unique index), so this is that row's amount or 0.
   *
   * ⚠️ IT IS *NOT* SUBTRACTED FROM `availableCents` — owner 2026-08-28. It is
   * carried separately so a surface can say "this much of what you see is
   * waiting on approval" without pretending the money already left.
   */
  readonly pendingCents: number;
  /**
   * What has actually LEFT: the sum of every SETTLED request. Subtracted from
   * `availableCents` forever, because the owner really did PayPal it.
   */
  readonly settledCents: number;
  /**
   * What may be withdrawn right now. Never negative.
   *
   * ⚠️ RECORDED − SETTLED. An open request does not reduce it; `canRequest`
   * (and the DB index behind it) is what stops a second request, not a smaller
   * number here.
   */
  readonly availableCents: number;
  /** `availableCents` in credits, formatted. */
  readonly availableCredits: string;
  readonly minimumCents: number;
  /** How far SHORT of the minimum they are; 0 once they are over it. */
  readonly shortfallCents: number;
  /** True when a request could be raised this instant. */
  readonly canRequest: boolean;
  readonly hasDestination: boolean;
  readonly paypalEmailMasked: string | null;
  readonly openRequest: EditorWithdrawalRequestView | null;
  /**
   * ⚠️ TAX — the second hard gate. `null` for `usPerson` means the ONE
   * question has not been answered yet, which is a different missing thing
   * from "answered but no signed form uploaded", and the surface has to be able
   * to say which. NONE of these fields carries any part of the DOCUMENT: the
   * storage key is never selected by this module at all.
   */
  readonly usPerson: boolean | null;
  readonly hasTaxForm: boolean;
  /** "W-8BEN" / "W-9" — the human spelling, or null when nothing is on file. */
  readonly taxFormLabel: string | null;
  readonly taxFormFiledAt: Date | null;
  /**
   * ⚠️ DISCORD — the third hard gate (owner 2026-08-14). Carried WHOLE rather
   * than flattened to a boolean, because `allowed: false` alone cannot tell the
   * surface whether to say "join the server" or "this is our fault, try again":
   * `reason` and `userActionable` are what make that difference sayable, and
   * `message` is already written to be true in every case.
   */
  readonly discord: EditorPayoutDiscordGate;
  /**
   * EVERY request this editor has ever raised (open, settled, cancelled),
   * newest first. Scoped to `editorUserId` — see `listEditorWithdrawalHistory`.
   * Never `listEditorWithdrawalRequests`, which is the ADMIN-WIDE, unscoped
   * list further down this file.
   */
  readonly history: ReadonlyArray<EditorWithdrawalRequestView>;
}

export type EditorWithdrawalRefusal =
  /** No PayPal address on file. The owner has nowhere to send it. */
  | "NO_DESTINATION"
  /**
   * The US-person question is unanswered, or the signed certificate is not on
   * file. Deliberately ONE refusal rather than two: the surface distinguishes
   * the two cases from `usPerson` / `hasTaxForm` on the summary, and a refusal
   * union that grows a code per missing field stops being a shape callers can
   * exhaustively handle.
   */
  | "NO_TAX_FORM"
  /**
   * NOT IN THE RIPPLE DISCORD, definitively: `not_linked` or `not_in_guild`.
   * Discord answered about THIS EDITOR and the answer was no. The editor can
   * fix it, and `summary.discord.message` says how.
   *
   * ⚠️ IT USED TO ALSO COVER "WE COULD NOT FIND OUT", AND THAT WAS A BUG.
   * Told to an editor who HAS joined — because our bot token is stale, or
   * Discord 500'd — it is a false accusation attached to their pay. Those cases
   * now refuse under `DISCORD_UNVERIFIED`. Do not merge the two back together.
   */
  | "NO_DISCORD"
  /**
   * WE COULD NOT CHECK: `bot_misconfigured`, `rate_limited`, `unreachable`.
   *
   * ⚠️ MONEY IS THE ONE PLACE AN INDETERMINATE ANSWER STILL REFUSES. Everywhere
   * else in this feature an outage fails OPEN, because the cost is somebody
   * briefly kept from work. Cash does not move on a guess, so this fails CLOSED
   * — but under its own name, with the gate's "this is on us, your balance is
   * untouched, try again" sentence, so the editor is never told they did
   * something wrong when the fault is ours.
   */
  | "DISCORD_UNVERIFIED"
  /**
   * Under 10 credits. The refusal names the shortfall — and says WHICH of the
   * two things is short, because "your balance is $4 below the floor" and "you
   * typed an amount below the floor while holding $40" are different problems
   * with different fixes.
   */
  | "BELOW_MINIMUM"
  /**
   * The editor asked for more than they have available. Distinct from
   * BELOW_MINIMUM because the fix is the opposite direction, and distinct from
   * a validation error because the number was well-formed — it was just too
   * big for their balance THIS INSTANT (an open request commits its amount, so
   * the ceiling moves).
   */
  | "ABOVE_AVAILABLE"
  /**
   * The amount was not a payable figure at all — not a number, negative, or
   * carrying a third decimal place. Separate from BELOW_MINIMUM/ABOVE_AVAILABLE
   * so the surface can fix the INPUT rather than telling the editor to change
   * how much they want.
   */
  | "INVALID_AMOUNT"
  /** A request is already open. One at a time — see the partial unique index. */
  | "ALREADY_OPEN";

export type RequestEditorWithdrawalResult =
  | {
      readonly ok: true;
      readonly request: EditorWithdrawalRequestView;
      /** Handed to the notifier; NEVER returned to a browser. */
      readonly ownerNotificationCiphertext: string;
    }
  | {
      readonly ok: false;
      readonly refusal: EditorWithdrawalRefusal;
      readonly error: string;
      readonly summary: EditorWithdrawalSummary;
    };

function toView(row: {
  id: string;
  editorUserId: string;
  amountCents: number;
  status: string;
  paypalEmailMasked: string;
  requestedAt: Date;
  settledAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
}): EditorWithdrawalRequestView {
  return {
    id: row.id,
    editorUserId: row.editorUserId,
    amountCents: row.amountCents,
    // Not a second stored figure — the same cents through the one named
    // conversion, because the owner (and the editor) think in credits.
    amountCredits: formatCredits(row.amountCents),
    status: row.status,
    paypalEmailMasked: row.paypalEmailMasked,
    requestedAt: row.requestedAt,
    settledAt: row.settledAt,
    cancelledAt: row.cancelledAt,
    cancelReason: row.cancelReason ?? null,
  };
}

/**
 * Prisma `select` for a request row that is SAFE to serialise. The ciphertext
 * column is absent, so no handler can spread it into a response.
 */
const REQUEST_VIEW_SELECT = {
  id: true,
  editorUserId: true,
  amountCents: true,
  status: true,
  paypalEmailMasked: true,
  requestedAt: true,
  settledAt: true,
  cancelledAt: true,
  cancelReason: true,
} as const;

/**
 * What this editor could withdraw, and why they can or cannot.
 *
 * Read-only and scoped to the editor's OWN rows — the standing rule that "an
 * editor never sees another org's or another student's data, earnings, or pay"
 * (lib/editor/auth.ts) holds here too.
 */
/**
 * ⛳ THE ONE PLACE THE WITHDRAWABLE CEILING IS DERIVED. Two callers — the
 * summary an editor reads before asking, and the re-check `settleEditorWithdrawalRequest`
 * runs before the owner is told he paid. They MUST be the same number: cause #5
 * of this lane's audit was "one figure derived in two places with different
 * rules", and a second derivation here is how a settle-time ceiling would drift
 * back into agreeing with the bug it exists to catch.
 *
 * ⚠️ SETTLED ONLY — owner 2026-08-28, "it shoudlnt reduce the blaance they have
 * until I have approved the payout". A REQUESTED row is money the editor still
 * has. `EDITOR_WITHDRAWAL_COMMITTED_STATUSES` deliberately still names BOTH and
 * is still read by the admin payout rail (lib/editor/payout.ts
 * `assertWouldNotOverpay`), which must stay conservative: it may not send cash
 * on an earning an open request is already asking for.
 *
 * Floored at zero: a negative balance must read as "nothing available", never as
 * a credit.
 */
async function readEditorBalance(
  editorUserId: string,
  client: PrismaOrTx,
): Promise<{ recordedCents: number; settledCents: number; availableCents: number }> {
  const [recorded, settled] = await Promise.all([
    client.editorEarning.aggregate({
      where: { editorUserId, status: "RECORDED" },
      _sum: { amountCents: true },
    }),
    client.editorWithdrawalRequest.aggregate({
      where: { editorUserId, status: EDITOR_WITHDRAWAL_SETTLED_STATUS },
      _sum: { amountCents: true },
    }),
  ]);
  const recordedCents = recorded._sum.amountCents ?? 0;
  const settledCents = settled._sum.amountCents ?? 0;
  return {
    recordedCents,
    settledCents,
    availableCents: Math.max(0, recordedCents - settledCents),
  };
}

export async function getEditorWithdrawalSummary(
  editorUserId: string,
  client: PrismaOrTx = prisma,
): Promise<EditorWithdrawalSummary> {
  const [balance, openRow, destination, tax, discord, history] =
    await Promise.all([
      readEditorBalance(editorUserId, client),
      client.editorWithdrawalRequest.findFirst({
        where: { editorUserId, status: EDITOR_WITHDRAWAL_OPEN_STATUS },
        select: REQUEST_VIEW_SELECT,
      }),
      getEditorPayoutAccountView(editorUserId, client),
      getEditorTaxFormStatus(editorUserId, client),
      // ⚠️ IN THE SAME `Promise.all` AS THE DATABASE READS, not before them: the
      // Discord lookup is the only network hop on this path and serialising it
      // would add its whole latency to every render of the payout screen. It is
      // memoised for 5 minutes per process inside `lib/discord/membership.ts`, so
      // a real editor's repeated page loads make ONE Discord call, not one each.
      // It never throws (see `assertEditorPayoutAllowed`), so it cannot reject
      // this `Promise.all` and turn a summary read into a 500.
      assertEditorPayoutAllowed(editorUserId),
      listEditorWithdrawalHistory(editorUserId, client),
    ]);

  const { recordedCents, settledCents, availableCents } = balance;
  // At most ONE open row can exist (the partial unique index), so the row we
  // already fetched IS the whole pending total — no second aggregate for it.
  const pendingCents = openRow?.amountCents ?? 0;
  // Unchanged meaning: everything accounted for, open or paid. Kept because the
  // API serialises it; it is NOT what `availableCents` subtracts any more.
  const committedCents = settledCents + pendingCents;
  const shortfallCents = Math.max(
    0,
    EDITOR_WITHDRAWAL_MINIMUM_CENTS - availableCents,
  );
  // Money moves only on "met" (confirmed member) or "not_required" (this
  // deployment has no Discord requirement — and onboarding said so).
  const requirement = editorDiscordRequirement(discord);
  const discordSatisfied = requirement === "met" || requirement === "not_required";

  return {
    recordedCents,
    committedCents,
    pendingCents,
    settledCents,
    availableCents,
    availableCredits: formatCredits(availableCents),
    minimumCents: EDITOR_WITHDRAWAL_MINIMUM_CENTS,
    shortfallCents,
    canRequest:
      destination.configured &&
      // ⚠️ THE TAX GATE IS PART OF `canRequest`, NOT ONLY OF THE REFUSAL. A
      // button that is enabled and then refuses is a button that teaches an
      // editor the product is broken.
      tax.satisfied &&
      // ⚠️ AND THE DISCORD GATE, for the same reason the tax gate is here: a
      // button that is enabled and then refuses teaches an editor the product
      // is broken.
      //
      // ⛳ THE SHARED VERDICT, NOT `discord.allowed`. `allowed` is false on
      // `not_configured` too — a deployment with no bot token — and reading it
      // raw is what disabled the button forever for editors whose onboarding
      // had already told them they were all set.
      discordSatisfied &&
      shortfallCents === 0 &&
      openRow === null,
    hasDestination: destination.configured,
    paypalEmailMasked: destination.paypalEmailMasked,
    openRequest: openRow ? toView(openRow) : null,
    usPerson: tax.usPerson,
    hasTaxForm: tax.filed !== null,
    taxFormLabel: tax.filed?.label ?? null,
    taxFormFiledAt: tax.filed?.uploadedAt ?? null,
    discord,
    history,
  };
}

/**
 * EVERY request this editor has ever raised — open, settled, cancelled — newest
 * first. Scoped to `editorUserId`, unlike `listEditorWithdrawalRequests` below
 * (the ADMIN-WIDE queue read): a different editor's rows must never appear here,
 * no matter how the caller is reached.
 *
 * Same `REQUEST_VIEW_SELECT` as everywhere else in this file, so a cancelled
 * row's `cancelReason` rides along without a second query shape to keep in sync.
 */
export async function listEditorWithdrawalHistory(
  editorUserId: string,
  client: PrismaOrTx = prisma,
): Promise<ReadonlyArray<EditorWithdrawalRequestView>> {
  const rows = await client.editorWithdrawalRequest.findMany({
    where: { editorUserId },
    orderBy: { requestedAt: "desc" },
    take: 50,
    select: REQUEST_VIEW_SELECT,
  });
  return rows.map(toView);
}

/**
 * The refusal text for the tax gate. TWO messages behind ONE refusal code,
 * because "you have not answered the question" and "you answered it but never
 * sent the form back" need different next actions from the editor — and a
 * refusal that says "tax form missing" to someone who has not yet been asked
 * anything reads as a bug.
 *
 * ⚠️ IT NAMES THE FORM. Owner 2026-08-09: *"can I just send them a form through
 * ripple"*. "A tax form is required" makes a Filipino editor go and find out
 * which of the IRS's forms a foreign contractor files; "send us your W-8BEN"
 * does not.
 */
function taxRefusalMessage(summary: EditorWithdrawalSummary): string {
  if (summary.usPerson === null) {
    return (
      "Answer the tax question on your payout details first: whether you are " +
      "a US person decides which form we need from you. We have to have it on " +
      "file BEFORE you are paid, not after."
    );
  }
  const label = summary.usPerson ? "W-9" : "W-8BEN";
  return (
    `Send back your signed ${label} before requesting a withdrawal. Download ` +
    `the blank form from your payout details, sign it, and upload it there. ` +
    `We have to have it on file BEFORE you are paid, not after.`
  );
}

/** A Prisma unique-constraint violation. */
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: string }).code === "P2002"
  );
}

/**
 * Raise ONE withdrawal request for `editorUserId`.
 *
 * NEVER THROWS for a business refusal — an editor surface has to distinguish
 * "you have not told us where to send it" from "you are $4.50 short" from
 * "you already asked", and an exception cannot. A database failure DOES throw.
 *
 * ═══ ONE OPEN REQUEST AT A TIME IS THE DATABASE'S JOB, NOT THIS FUNCTION'S ══
 * The pre-check below is a nicety that produces a good error message. The
 * ENFORCEMENT is `EditorWithdrawalRequest_one_open_per_editor_idx`, a PARTIAL
 * UNIQUE INDEX on `editorUserId WHERE status = 'REQUESTED'`. Two clicks land in
 * two request threads; both read "no open request"; both reach the insert; the
 * index rejects the second with P2002, which is caught here and reported as
 * ALREADY_OPEN. Without it the owner receives TWO emails for the SAME money and
 * pays it twice by hand — a double payment with no reconciler, no unique
 * provider reference and no CAS watching, because the duplicate has moved out
 * of the code and into a person.
 */
export interface RequestEditorWithdrawalOptions {
  /**
   * How much, in CREDITS, as the editor typed it ("15", "15.5", "15.50").
   *
   * OMITTED or null = the whole available balance, which is what this function
   * has always done and is what the input defaults to on the screen. A STRING
   * and not a number on purpose: a number has already been through a float by
   * the time it gets here, and this lane refuses to launder one.
   */
  readonly amountCredits?: string | null;
}

export async function requestEditorWithdrawal(
  editorUserId: string,
  options: RequestEditorWithdrawalOptions = {},
  client: PrismaOrTx = prisma,
): Promise<RequestEditorWithdrawalResult> {
  const summary = await getEditorWithdrawalSummary(editorUserId, client);

  if (!summary.hasDestination) {
    return {
      ok: false,
      refusal: "NO_DESTINATION",
      error:
        "Add your PayPal email before requesting a withdrawal: there is " +
        "nowhere to send the money without it.",
      summary,
    };
  }
  // ⚠️ BEFORE the money checks, and before ALREADY_OPEN: this is the one the
  // whole lane exists for, and the ordering means an editor is told to send the
  // form the FIRST time they look at the screen rather than after they have
  // cleared the balance hurdle.
  if (summary.usPerson === null || !summary.hasTaxForm) {
    return {
      ok: false,
      refusal: "NO_TAX_FORM",
      error: taxRefusalMessage(summary),
      summary,
    };
  }
  // ⚠️ THE DISCORD GATE SITS HERE — AFTER the two checks that cost nothing and
  // BEFORE everything else. Owner 2026-08-14: *"only if theyre on the discord
  // they should be able to be paid out"*. The ordering is not cosmetic: this is
  // the only check on the path that makes a NETWORK call, so an editor who has
  // not added a PayPal address yet is told that without a Discord round trip,
  // while nobody reaches the insert without a confirmed membership.
  //
  // ⛳ THE SHARED VERDICT DECIDES, AND IT DECIDES THREE WAYS, NOT TWO.
  //   not_required  → this deployment has no Discord requirement and onboarding
  //                   never asked for one. Refusing here is the trap that let
  //                   an editor work, earn, and never be paid. Falls through.
  //   unmet         → a real answer about them. NO_DISCORD, and it is fair.
  //   indeterminate → we could not ask. Fail CLOSED (money), but say so.
  const discordRequirement = editorDiscordRequirement(summary.discord);
  if (discordRequirement === "unmet" || discordRequirement === "indeterminate") {
    return {
      ok: false,
      refusal: discordRequirement === "unmet" ? "NO_DISCORD" : "DISCORD_UNVERIFIED",
      // Written by the gate, per outcome. On the indeterminate branch it says
      // the check is on US and the balance is untouched — it must never read as
      // "you did not join" when the truth is "we could not ask".
      error: summary.discord.message,
      summary,
    };
  }
  if (summary.openRequest) {
    return {
      ok: false,
      refusal: "ALREADY_OPEN",
      error:
        `You already have a withdrawal request for ` +
        `${formatCredits(summary.openRequest.amountCents)} credits waiting to ` +
        `be paid. Only one can be open at a time — once it's paid or cancelled ` +
        `you can ask for the rest.`,
      summary,
    };
  }

  // ═══ HOW MUCH? The editor's figure if they gave one, else the whole balance.
  const parsed: ParsedWithdrawalAmount =
    options.amountCredits == null
      ? { ok: true, cents: summary.availableCents }
      : parseWithdrawalAmountCredits(options.amountCredits);
  if (!parsed.ok) {
    return { ok: false, refusal: "INVALID_AMOUNT", error: parsed.error, summary };
  }
  const amountCents = parsed.cents;

  if (amountCents < EDITOR_WITHDRAWAL_MINIMUM_CENTS) {
    // ⚠️ NAME THE SHORTFALL, AND SAY WHICH THING IS SHORT. Two messages behind
    // one refusal code (the `NO_TAX_FORM` pattern): "you have not earned enough
    // yet" and "you typed less than the floor while holding plenty" are the
    // same rule but completely different next actions. Both units, because the
    // confusion between credits and dollars is a live hazard on this feature.
    const floor = formatCredits(EDITOR_WITHDRAWAL_MINIMUM_CENTS);
    return {
      ok: false,
      refusal: "BELOW_MINIMUM",
      error:
        summary.shortfallCents > 0
          ? `You need ${floor} credits ($${floor}) to withdraw. You have ` +
            `${summary.availableCredits}, ` +
            `${formatCredits(summary.shortfallCents)} more to go.`
          : `The smallest withdrawal is ${floor} credits ($${floor}). You asked ` +
            `for ${formatCredits(amountCents)} — ask for at least ${floor}. You ` +
            `have ${summary.availableCredits} available.`,
      summary,
    };
  }

  if (amountCents > summary.availableCents) {
    // The ceiling is the DERIVED balance, so it already accounts for every
    // amount an earlier request committed. Naming both numbers, because "too
    // much" without the ceiling makes the editor guess.
    return {
      ok: false,
      refusal: "ABOVE_AVAILABLE",
      error:
        `You asked for ${formatCredits(amountCents)} credits but only ` +
        `${summary.availableCredits} is available right now. Anything already ` +
        `paid out is gone from this figure for good.`,
      summary,
    };
  }

  // Read the CIPHERTEXT exactly once, here, to snapshot it onto the request and
  // to hand to the notifier. It is never returned to a browser: the caller
  // routes put `request` in the body and pass `ownerNotificationCiphertext`
  // straight to `./withdrawal-notify`.
  const account = await client.editorPayoutAccount.findUnique({
    where: { userId: editorUserId },
    select: { paypalEmailEncrypted: true, paypalEmailMasked: true, version: true },
  });
  if (!account) {
    // The destination was deleted between the summary read and here. Refuse
    // rather than inserting a row with no address — the CHECK would reject it
    // anyway, and a clean refusal is a better message than a constraint error.
    return {
      ok: false,
      refusal: "NO_DESTINATION",
      error:
        "Add your PayPal email before requesting a withdrawal: there is " +
        "nowhere to send the money without it.",
      summary,
    };
  }

  // Re-read the FILED certificate id here, immediately before the insert, for
  // the same reason the ciphertext is re-read above: the summary is a snapshot
  // taken earlier, and the row this request pins itself to must be the one that
  // is on file NOW. A re-upload between the two reads supersedes the old form,
  // and the payment must name the certificate it was actually made under.
  const taxFormId = await getFiledEditorTaxFormId(editorUserId, client);
  if (!taxFormId) {
    // The form was superseded (and not yet replaced) between the summary read
    // and here. Refuse rather than inserting — `taxFormId` is NOT NULL, so the
    // alternative is a constraint error, and this is a better message.
    return {
      ok: false,
      refusal: "NO_TAX_FORM",
      error: taxRefusalMessage(summary),
      summary,
    };
  }

  try {
    const row = await client.editorWithdrawalRequest.create({
      data: {
        editorUserId,
        // ⚠️ THE COMMITTED FIGURE, and the ONE place it is decided. Everything
        // downstream — the owner's email, the Discord ping, the admin queue —
        // reads it back off this row rather than re-deriving it, so the record
        // and the notifications can never disagree about what was asked for.
        // Always <= availableCents and >= the floor: both were just checked, and
        // the DB CHECK `EditorWithdrawalRequest_meets_minimum` re-states the
        // floor underneath in case a future writer forgets.
        amountCents,
        status: EDITOR_WITHDRAWAL_OPEN_STATUS,
        // SNAPSHOT: what the owner will actually be shown, frozen now, so a
        // later edit of the destination cannot rewrite history.
        paypalEmailEncrypted: account.paypalEmailEncrypted,
        paypalEmailMasked: account.paypalEmailMasked,
        destinationVersion: account.version,
        // SNAPSHOT, same discipline: which W-8BEN / W-9 was on file when this
        // payment was authorised. NOT NULL at the database.
        taxFormId,
      },
      select: REQUEST_VIEW_SELECT,
    });
    return {
      ok: true,
      request: toView(row),
      ownerNotificationCiphertext: account.paypalEmailEncrypted,
    };
  } catch (err) {
    if (isUniqueViolation(err)) {
      // The partial unique index bit. A concurrent click won; this one is a
      // no-op, and CRUCIALLY it does not notify the owner a second time.
      return {
        ok: false,
        refusal: "ALREADY_OPEN",
        error:
          "You already have a withdrawal request waiting to be paid. Only one " +
          "can be open at a time.",
        summary,
      };
    }
    throw err;
  }
}

export type SettleEditorWithdrawalRefusal =
  | "NOT_FOUND"
  /** Already SETTLED or CANCELLED — a terminal row is never re-decided. */
  | "NOT_OPEN"
  /**
   * ⛔ THE SETTLE-TIME CEILING. The editor no longer has this much coming: their
   * accruals were FORFEITED (they released the jobs) after they asked. Marking
   * it paid would tell the owner to send cash for work nobody delivered. See the
   * file header.
   */
  | "BALANCE_FELL"
  /**
   * The acting admin IS the editor being paid or released. Four eyes is the
   * control on this lane — `/paid` has always refused this and the admin panel
   * did not, so the control existed on one surface only. It now lives HERE, in
   * the shared function, so no future door can be opened without it.
   */
  | "SELF_DECISION";

export type ResolveEditorWithdrawalResult =
  | { readonly ok: true; readonly request: EditorWithdrawalRequestView }
  | {
      readonly ok: false;
      readonly refusal: SettleEditorWithdrawalRefusal;
      readonly error: string;
    };

/**
 * ⛔ THE TWO GATES BOTH ADMIN TRANSITIONS SHARE. Returns a refusal, or `null`
 * when the acting admin may resolve this request.
 *
 *   SELF_DECISION  the admin IS the editor. Four eyes: one person may not be
 *                  payer and payee on a payment nobody independent confirms.
 *                  `/paid` has enforced this since 2026-08-14; the admin panel
 *                  never did, and CANCEL — which RELEASES money back to the
 *                  balance — had no actor check at all. It lives here now, in
 *                  the ONE function both doors call, rather than on a surface.
 *   BALANCE_FELL   (settle only) the ceiling, RE-CHECKED. See the file header:
 *                  earnings mint at CLAIM and are FORFEITED on RELEASE, so the
 *                  create-time check measured a number that had not stopped
 *                  moving. CANCEL is exempt because it sends nothing outward —
 *                  releasing an over-large request is exactly the right fix
 *                  when the balance has fallen, and refusing it would leave the
 *                  row wedged open forever with no legal transition.
 *
 * `findFirst` on `status: REQUESTED`, not `findUnique` on the id: a terminal or
 * missing row yields `null` and falls straight through to the CAS below, which
 * already tells NOT_FOUND and NOT_OPEN apart. Nothing here duplicates that.
 *
 * ⚠️ DELIBERATELY NOT WRAPPED IN A TRANSACTION, and that is not a shortcut. The
 * CAS on `status: REQUESTED` is what makes the flip atomic — two admins still
 * produce exactly one settlement. Postgres runs READ COMMITTED, so a forfeit
 * committing between this read and that write is equally invisible inside a
 * transaction as outside one; only SERIALIZABLE would change that, at a cost
 * this path does not need. What this catches is the SLOW, HUMAN race — an
 * editor who released their jobs on Tuesday and an owner clicking "I paid this"
 * today — which is the one that actually happens. Same posture, and the same
 * reasoning, as `assertWouldNotOverpay` in lib/editor/payout.ts.
 */
async function assertResolvable(
  requestId: string,
  actingUserId: string,
  action: "settle" | "cancel",
  client: PrismaOrTx,
): Promise<Extract<ResolveEditorWithdrawalResult, { ok: false }> | null> {
  const open = await client.editorWithdrawalRequest.findFirst({
    where: { id: requestId, status: EDITOR_WITHDRAWAL_OPEN_STATUS },
    select: { editorUserId: true, amountCents: true },
  });
  if (!open) return null;

  if (open.editorUserId === actingUserId) {
    return {
      ok: false,
      refusal: "SELF_DECISION",
      error:
        `You can't ${action === "settle" ? "mark your own withdrawal paid" : "cancel your own withdrawal"} — ` +
        `someone else has to confirm what happened to the money. Ask another ` +
        `Ripple admin to do it. Nothing was changed.`,
    };
  }

  if (action === "cancel") return null;

  const { availableCents } = await readEditorBalance(open.editorUserId, client);
  if (open.amountCents > availableCents) {
    // ⚠️ NAME ALL THREE NUMBERS AND SAY WHY. A refusal that only says "failed"
    // is how this gets worked around by hand — the owner opens PayPal anyway
    // and sends the money the software just refused to record.
    return {
      ok: false,
      refusal: "BALANCE_FELL",
      error:
        `NOT marking this paid, and DO NOT send the money. This editor asked ` +
        `for $${formatCredits(open.amountCents)} but only ` +
        `$${formatCredits(availableCents)} is still owed to them — ` +
        `$${formatCredits(open.amountCents - availableCents)} has gone since ` +
        `they asked. Earnings are recorded when an editor CLAIMS a job and ` +
        `forfeited when they RELEASE it, so that difference is work nobody ` +
        `delivered. Cancel this request and ask them to request again for what ` +
        `they actually have.`,
    };
  }

  return null;
}

/**
 * ADMIN-ONLY: record that the owner paid this request BY HAND.
 *
 * ⚠️ THIS IS A HUMAN'S CLAIM, NOT PROVIDER-VERIFIED PROVENANCE. `settlementNote`
 * is free text (a PayPal transaction id, a date, a sentence) and is never
 * copied onto an `EditorEarning` row, whose PAID state means something
 * stricter. See the header for why the earnings stay RECORDED.
 *
 * The CAS is on `status: REQUESTED`, so two admins clicking "mark paid" produce
 * exactly one settlement — the loser gets NOT_OPEN rather than a second write.
 * It is ALSO what makes settle→cancel harmless: once this row is SETTLED,
 * `cancelEditorWithdrawalRequest` matches zero rows and cannot release money
 * that has already left.
 *
 * ⛔ `assertResolvable` RE-CHECKS THE CEILING HERE, not only at create time. An
 * editor can forfeit the accruals behind an open request by releasing the jobs,
 * so the balance can fall between the ask and the settle. See the file header
 * for the reproduction this closes.
 */
export async function settleEditorWithdrawalRequest(
  requestId: string,
  settledByUserId: string,
  settlementNote: string | null,
  client: PrismaOrTx = prisma,
): Promise<ResolveEditorWithdrawalResult> {
  const refusal = await assertResolvable(requestId, settledByUserId, "settle", client);
  if (refusal) return refusal;

  const updated = await client.editorWithdrawalRequest.updateMany({
    where: { id: requestId, status: EDITOR_WITHDRAWAL_OPEN_STATUS },
    data: {
      status: EDITOR_WITHDRAWAL_SETTLED_STATUS,
      settledAt: new Date(),
      settledByUserId,
      settlementNote: settlementNote?.trim() || null,
    },
  });
  return finishResolve(requestId, updated.count, client);
}

/**
 * ADMIN-ONLY: cancel an open request. RELEASES the commitment — the amount
 * stops being subtracted, so the money becomes withdrawable again immediately.
 *
 * This is the release path the lane needs precisely because it never claimed
 * any `EditorEarning` rows: there is nothing to un-claim, only an amount to
 * stop counting.
 *
 * ⛔ IT MOVES MONEY *INWARDS*, WHICH IS THE DOUBLE-PAY DIRECTION, so it takes
 * an actor and refuses SELF_DECISION exactly like the settle above. Its caller
 * also gates it on `editors.payout` now. It is deliberately NOT subject to the
 * settle-time ceiling: releasing an over-large request is the correct action
 * when the balance has fallen, and refusing it would wedge the row open with no
 * legal transition left.
 */
export async function cancelEditorWithdrawalRequest(
  requestId: string,
  cancelledByUserId: string,
  cancelReason: string | null,
  client: PrismaOrTx = prisma,
): Promise<ResolveEditorWithdrawalResult> {
  const refusal = await assertResolvable(requestId, cancelledByUserId, "cancel", client);
  if (refusal) return refusal;

  const updated = await client.editorWithdrawalRequest.updateMany({
    where: { id: requestId, status: EDITOR_WITHDRAWAL_OPEN_STATUS },
    data: {
      status: EDITOR_WITHDRAWAL_CANCELLED_STATUS,
      cancelledAt: new Date(),
      cancelReason: cancelReason?.trim() || null,
    },
  });
  return finishResolve(requestId, updated.count, client);
}

/**
 * Shared tail for both admin transitions: turn a CAS `count` into a truthful
 * result. `count === 0` means the row was missing OR already terminal, and
 * those are different messages, so the row is re-read to say which.
 */
async function finishResolve(
  requestId: string,
  count: number,
  client: PrismaOrTx,
): Promise<ResolveEditorWithdrawalResult> {
  const row = await client.editorWithdrawalRequest.findUnique({
    where: { id: requestId },
    select: REQUEST_VIEW_SELECT,
  });
  if (!row) {
    return {
      ok: false,
      refusal: "NOT_FOUND",
      error: `No withdrawal request ${requestId}.`,
    };
  }
  if (count === 0) {
    return {
      ok: false,
      refusal: "NOT_OPEN",
      error:
        `Withdrawal request ${requestId} is already ${row.status}. A settled ` +
        `or cancelled request is never re-decided.`,
    };
  }
  return { ok: true, request: toView(row) };
}

export type AdminEditorWithdrawalRow = EditorWithdrawalRequestView & {
  readonly editorUserId: string;
  readonly editor: { readonly name: string | null; readonly email: string };
};

/**
 * ADMIN queue read. OPEN requests first (oldest first — the person who has
 * waited longest is paid first), then settled/cancelled history (newest first).
 *
 * TWO queries rather than one `orderBy: [{ status }, …]`: sorting by the status
 * STRING would order CANCELLED, REQUESTED, SETTLED alphabetically and bury the
 * only rows that need action under the cancelled ones. The ordering is a
 * product decision, so it is expressed explicitly instead of being an accident
 * of how the three words happen to be spelled.
 *
 * MASKED ADDRESSES ONLY — `REQUEST_VIEW_SELECT` does not select the ciphertext,
 * so the admin table cannot leak an editor's real PayPal address either.
 */
export async function listEditorWithdrawalRequests(
  options: { readonly take?: number } = {},
  client: PrismaOrTx = prisma,
): Promise<ReadonlyArray<AdminEditorWithdrawalRow>> {
  const take = options.take ?? 200;
  const select = {
    ...REQUEST_VIEW_SELECT,
    editorUserId: true,
    editor: { select: { name: true, email: true } },
  } as const;

  const [open, resolved] = await Promise.all([
    client.editorWithdrawalRequest.findMany({
      where: { status: EDITOR_WITHDRAWAL_OPEN_STATUS },
      orderBy: { requestedAt: "asc" },
      take,
      select,
    }),
    client.editorWithdrawalRequest.findMany({
      where: { status: { not: EDITOR_WITHDRAWAL_OPEN_STATUS } },
      orderBy: { requestedAt: "desc" },
      take,
      select,
    }),
  ]);

  return [...open, ...resolved]
    .slice(0, take)
    .map((row) => ({
      ...toView(row),
      editorUserId: row.editorUserId,
      editor: row.editor,
    }));
}
