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
 *     available = Σ(RECORDED earnings) − Σ(REQUESTED|SETTLED request amounts)
 *
 * A CANCELLED request drops out of the subtraction, which is exactly what
 * "release the money" has to mean when no rows were claimed. `Math.max(0, …)`
 * floors it, because an earning can leave the RECORDED pool underneath a
 * SETTLED request (an admin paying it through the separate, flag-gated admin
 * path) and a negative balance must read as "nothing available", never as a
 * credit.
 *
 * ⚠️ WHAT THAT DERIVATION ASSUMES, STATED SO IT CAN BE CHECKED: that nothing
 * moves an `EditorEarning` out of RECORDED behind this lane's back except the
 * flag-gated admin payout path. That is true today (two writers, both audited).
 * It stops being true the moment a third writer appears — which is precisely
 * what the write-ownership guard exists to prevent, and why this module leans
 * on it rather than duplicating it.
 *
 * ═══ THE LIFECYCLE, IN FULL ════════════════════════════════════════════════
 *   REQUESTED  the editor asked. The owner is emailed (`./withdrawal-notify`).
 *              The amount is COMMITTED — it is subtracted from `available`, so
 *              the same money cannot be asked for twice.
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
 * lib-only + WORKER-SAFE: Prisma only (plus two pure helpers). No Next imports.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
// PURE (no Prisma, no I/O). THE one place credits meet dollars — owner
// 2026-08-08, "One credit is $1 USD".
import { CREDIT_CENTS, formatCredits } from "@/lib/credits/cash-value";
import { getEditorPayoutAccountView } from "./payout-account";
import { getEditorTaxFormStatus, getFiledEditorTaxFormId } from "./tax-form";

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

/** What a client may know about one request. NEVER the encrypted address. */
export interface EditorWithdrawalRequestView {
  readonly id: string;
  readonly amountCents: number;
  /** The SAME figure in credits: 1050 cents -> "10.50". */
  readonly amountCredits: string;
  readonly status: string;
  readonly paypalEmailMasked: string;
  readonly requestedAt: Date;
  readonly settledAt: Date | null;
  readonly cancelledAt: Date | null;
}

export interface EditorWithdrawalSummary {
  /** Everything RECORDED for this editor, paid or not. */
  readonly recordedCents: number;
  /** Already asked for (open) or already paid by hand (settled). */
  readonly committedCents: number;
  /** What may be withdrawn right now. Never negative. */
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
  /** Under 10 credits. The refusal names the shortfall. */
  | "BELOW_MINIMUM"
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
  amountCents: number;
  status: string;
  paypalEmailMasked: string;
  requestedAt: Date;
  settledAt: Date | null;
  cancelledAt: Date | null;
}): EditorWithdrawalRequestView {
  return {
    id: row.id,
    amountCents: row.amountCents,
    // Not a second stored figure — the same cents through the one named
    // conversion, because the owner (and the editor) think in credits.
    amountCredits: formatCredits(row.amountCents),
    status: row.status,
    paypalEmailMasked: row.paypalEmailMasked,
    requestedAt: row.requestedAt,
    settledAt: row.settledAt,
    cancelledAt: row.cancelledAt,
  };
}

/**
 * Prisma `select` for a request row that is SAFE to serialise. The ciphertext
 * column is absent, so no handler can spread it into a response.
 */
const REQUEST_VIEW_SELECT = {
  id: true,
  amountCents: true,
  status: true,
  paypalEmailMasked: true,
  requestedAt: true,
  settledAt: true,
  cancelledAt: true,
} as const;

/**
 * What this editor could withdraw, and why they can or cannot.
 *
 * Read-only and scoped to the editor's OWN rows — the standing rule that "an
 * editor never sees another org's or another student's data, earnings, or pay"
 * (lib/editor/auth.ts) holds here too.
 */
export async function getEditorWithdrawalSummary(
  editorUserId: string,
  client: PrismaOrTx = prisma,
): Promise<EditorWithdrawalSummary> {
  const [recorded, committed, openRow, destination, tax] = await Promise.all([
    client.editorEarning.aggregate({
      where: { editorUserId, status: "RECORDED" },
      _sum: { amountCents: true },
    }),
    client.editorWithdrawalRequest.aggregate({
      where: {
        editorUserId,
        status: { in: [...EDITOR_WITHDRAWAL_COMMITTED_STATUSES] },
      },
      _sum: { amountCents: true },
    }),
    client.editorWithdrawalRequest.findFirst({
      where: { editorUserId, status: EDITOR_WITHDRAWAL_OPEN_STATUS },
      select: REQUEST_VIEW_SELECT,
    }),
    getEditorPayoutAccountView(editorUserId, client),
    getEditorTaxFormStatus(editorUserId, client),
  ]);

  const recordedCents = recorded._sum.amountCents ?? 0;
  const committedCents = committed._sum.amountCents ?? 0;
  // Floored at zero: see the header. A negative balance must read as "nothing
  // available", never as a credit the editor can spend.
  const availableCents = Math.max(0, recordedCents - committedCents);
  const shortfallCents = Math.max(
    0,
    EDITOR_WITHDRAWAL_MINIMUM_CENTS - availableCents,
  );

  return {
    recordedCents,
    committedCents,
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
      shortfallCents === 0 &&
      openRow === null,
    hasDestination: destination.configured,
    paypalEmailMasked: destination.paypalEmailMasked,
    openRequest: openRow ? toView(openRow) : null,
    usPerson: tax.usPerson,
    hasTaxForm: tax.filed !== null,
    taxFormLabel: tax.filed?.label ?? null,
    taxFormFiledAt: tax.filed?.uploadedAt ?? null,
  };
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
      "Answer the tax question on your payout details first — whether you are " +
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
export async function requestEditorWithdrawal(
  editorUserId: string,
  client: PrismaOrTx = prisma,
): Promise<RequestEditorWithdrawalResult> {
  const summary = await getEditorWithdrawalSummary(editorUserId, client);

  if (!summary.hasDestination) {
    return {
      ok: false,
      refusal: "NO_DESTINATION",
      error:
        "Add your PayPal email before requesting a withdrawal — there is " +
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
  if (summary.openRequest) {
    return {
      ok: false,
      refusal: "ALREADY_OPEN",
      error:
        `You already have a withdrawal request for ` +
        `${formatCredits(summary.openRequest.amountCents)} credits waiting to ` +
        `be paid. Only one can be open at a time.`,
      summary,
    };
  }
  if (summary.shortfallCents > 0) {
    // ⚠️ NAME THE SHORTFALL. "Below the minimum" makes the editor go and work
    // out how much more they need; the number is the whole content of the
    // message. Both units, because the confusion between credits and dollars is
    // a live hazard on this feature.
    return {
      ok: false,
      refusal: "BELOW_MINIMUM",
      error:
        `You need ${formatCredits(EDITOR_WITHDRAWAL_MINIMUM_CENTS)} credits ` +
        `($${formatCredits(EDITOR_WITHDRAWAL_MINIMUM_CENTS)}) to withdraw. ` +
        `You have ${summary.availableCredits} — ` +
        `${formatCredits(summary.shortfallCents)} more to go.`,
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
        "Add your PayPal email before requesting a withdrawal — there is " +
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
        amountCents: summary.availableCents,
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
  | "NOT_OPEN";

export type ResolveEditorWithdrawalResult =
  | { readonly ok: true; readonly request: EditorWithdrawalRequestView }
  | {
      readonly ok: false;
      readonly refusal: SettleEditorWithdrawalRefusal;
      readonly error: string;
    };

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
 */
export async function settleEditorWithdrawalRequest(
  requestId: string,
  settledByUserId: string,
  settlementNote: string | null,
  client: PrismaOrTx = prisma,
): Promise<ResolveEditorWithdrawalResult> {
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
 */
export async function cancelEditorWithdrawalRequest(
  requestId: string,
  cancelReason: string | null,
  client: PrismaOrTx = prisma,
): Promise<ResolveEditorWithdrawalResult> {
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
