/**
 * lib/editor/payout-account.ts — THE ONE WRITER AND THE ONE READER of an
 * editor's stored PayPal destination.
 *
 * Owner, 2026-08-09: *"have them input their paypal email though"*.
 *
 * ═══ ⛔ NOTHING HERE PAYS ANYBODY, AND NOTHING HERE CALLS A PROVIDER ═══════
 * This module stores an address and hands back a MASKED view of it. It imports
 * no payout rail, no escrow module, and `lib/editor/payout.ts` — which is still
 * gated on the fail-closed `EDITOR_PAYOUT_ENABLED` and still has exactly one
 * (admin) caller — is not imported and gains no caller from this lane.
 *
 * ═══ THE ADDRESS IS ENCRYPTED AT REST ══════════════════════════════════════
 * AES-256-GCM through `lib/encrypt.ts`, which is the repo's ONE crypto path
 * (`.semgrep/rippleugc.yml` → `token-crypto-bypass` refuses a second, ad-hoc
 * implementation). The same choice `CreatorPayoutInfo.details` already makes
 * for the brand-side payout blob.
 *
 * ⚠️ THE MASK IS NOT DERIVED AT READ TIME, AND THAT IS DELIBERATE. It is
 * computed once, in `setEditorPayPalEmail`, and written in the SAME statement
 * as the ciphertext. The alternative — decrypt on every read to build the mask
 * — would drag the PLAINTEXT into every list query, every admin table render
 * and every dashboard poll, i.e. into exactly the code paths most likely to
 * log, serialise, or accidentally forward it. The mask cannot drift from the
 * ciphertext because a single statement writes both and nothing else writes
 * either (asserted structurally by
 * `lib/editor/__tests__/withdrawal-destination-privacy.test.ts`).
 *
 * ═══ WHO MAY SEE WHAT ══════════════════════════════════════════════════════
 *   · the EDITOR who owns it, in the app        → MASKED  (`...View`)
 *   · an ADMIN, in the admin queue              → MASKED  (`...View`)
 *   · the OWNER, in the notification email      → FULL    (`revealFor...`)
 *
 * ═══ IT ALSO CARRIES THE ONE TAX QUESTION ══════════════════════════════════
 * `usPerson` (owner 2026-08-09, *"can I just send them a form through ripple"*)
 * is a yes/no SELF-DECLARATION and is NOT sensitive — it is returned whole to
 * the editor and to an admin. The signed certificate that follows from it is
 * the sensitive artefact, and it lives in its own table with its own rules
 * (`lib/editor/tax-form.ts`). See `setEditorTaxResidency` below.
 * The last one is the only plaintext exit, it is named so it is greppable, and
 * it exists because the owner is the human who has to type the address into
 * PayPal. It is never reachable from a route response.
 *
 * lib-only + WORKER-SAFE: Prisma + lib/encrypt. No Next imports.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decrypt, encrypt } from "@/lib/encrypt";
import {
  maskPayPalEmail,
  parsePayPalEmail,
  type PayPalEmailRejection,
} from "./payout-destination";

type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

/**
 * What a CLIENT is allowed to know about a stored destination. Note what is
 * absent: the ciphertext, and the address. `masked` is the whole disclosure.
 */
export interface EditorPayoutAccountView {
  readonly configured: boolean;
  readonly payoutMethod?: "PAYPAL" | "WISE";
  /** `ed****@example.com`, or null when nothing is on file. */
  readonly paypalEmailMasked: string | null;
  /** Bumped on every change — lets a UI notice a destination moved. */
  readonly version: number | null;
  readonly updatedAt: Date | null;
  /**
   * THE ONE TAX QUESTION, as the editor answered it about THEMSELVES: "are you
   * a US person?". `null` means it has not been asked yet — deliberately a
   * third state and not a defaulted `false`, because "we assumed they were
   * foreign" is not a thing a payer's file may say. Which certificate they owe
   * follows from this (`lib/editor/tax-form-catalog.ts`), and a withdrawal is
   * refused until BOTH this and the signed form are on file.
   *
   * ⚠️ NOT PII AND NOT SENSITIVE — it is a yes/no self-declaration, so unlike
   * the address it is returned to the editor and shown to an admin whole. The
   * SIGNED DOCUMENT is the sensitive artefact and it lives in its own table.
   */
  readonly usPerson: boolean | null;
}

export type SetEditorPayPalEmailResult =
  | {
      readonly ok: true;
      readonly view: EditorPayoutAccountView;
      /** True when this call created the row rather than updating it. */
      readonly created: boolean;
    }
  | {
      readonly ok: false;
      readonly rejection: PayPalEmailRejection | "INVALID_METHOD";
      readonly error: string;
    };

/**
 * Store (or replace) ONE editor's PayPal destination.
 *
 * `editorUserId` MUST come from the server session, never from a request body.
 * Setting somebody else's destination is redirecting their pay, so this
 * function taking an id is only safe because every caller passes the acting
 * user's own — asserted by the route tests, which drive a body carrying a
 * FOREIGN userId and prove it is ignored.
 *
 * NEVER THROWS on bad input — a malformed address is a structured refusal, so
 * the route can render the reason without an exception path. A crypto or
 * database failure DOES throw: those are not user errors and must not be
 * swallowed into "your address was saved" when it was not.
 */
export async function setEditorPayPalEmail(
  editorUserId: string,
  rawEmail: unknown,
  client: PrismaOrTx = prisma,
): Promise<SetEditorPayPalEmailResult> {
  return setEditorPayoutDestination(editorUserId, "PAYPAL", rawEmail, client);
}

export async function setEditorPayoutDestination(
  editorUserId: string, rawMethod: unknown, rawEmail: unknown, client: PrismaOrTx = prisma,
): Promise<SetEditorPayPalEmailResult> {
  if (rawMethod !== "PAYPAL" && rawMethod !== "WISE") return {ok:false,rejection:"INVALID_METHOD",error:"Choose Wise or PayPal."};
  const parsed = parsePayPalEmail(rawEmail);
  if (!parsed.ok) {
    return { ok: false, rejection: parsed.rejection, error: rawMethod === "WISE" ? parsed.error.replace("PayPal", "Wise") : parsed.error };
  }

  const existing = await client.editorPayoutAccount.findUnique({
    where: { userId: editorUserId },
    select: { id: true, version: true, usPerson: true },
  });

  // Ciphertext and mask are written TOGETHER, in one statement, by this one
  // function. That is what makes the mask trustworthy as a stand-in.
  const ciphertext = encrypt(parsed.email);

  const row = await client.editorPayoutAccount.upsert({
    where: { userId: editorUserId },
    create: {
      userId: editorUserId,
      payoutMethod: rawMethod,
      paypalEmailEncrypted: ciphertext,
      paypalEmailMasked: parsed.masked,
      version: 1,
    },
    update: {
      payoutMethod: rawMethod,
      paypalEmailEncrypted: ciphertext,
      paypalEmailMasked: parsed.masked,
      // Monotonic. A withdrawal request snapshots the version it was raised
      // against, so "did the destination move after the owner was emailed?" is
      // answerable without decrypting anything.
      version: { increment: 1 },
    },
    select: {
      payoutMethod: true,
      paypalEmailMasked: true,
      version: true,
      updatedAt: true,
      usPerson: true,
    },
  });

  return {
    ok: true,
    created: existing === null,
    view: {
      configured: true,
      payoutMethod: row.payoutMethod ?? "PAYPAL",
      paypalEmailMasked: row.paypalEmailMasked,
      version: row.version,
      updatedAt: row.updatedAt,
      usPerson: row.usPerson,
    },
  };
}

export type SetEditorTaxResidencyResult =
  | { readonly ok: true; readonly view: EditorPayoutAccountView }
  | {
      readonly ok: false;
      readonly refusal: "NO_ACCOUNT" | "NOT_A_BOOLEAN";
      readonly error: string;
    };

/**
 * Record THE ONE TAX QUESTION: is this editor a US person?
 *
 * Owner, 2026-08-09: *"can I just send them a form through ripple and they have
 * to fill it out and reupload it into ripple"*. Which form to send is the whole
 * reason this answer exists — a non-US contractor certifies on a W-8BEN, a US
 * person on a W-9 (`lib/editor/tax-form-catalog.ts`).
 *
 * ⚠️ IT IS A SELF-DECLARATION, AND IT IS SUPPOSED TO BE. The real IRS forms are
 * self-declarations too: the person certifies their own status and signs it.
 * Ripple stores the certificate; it does not evaluate one, and this function
 * takes no view on whether the answer is correct.
 *
 * ⚠️ IT LIVES ON THE PAYOUT ACCOUNT, SO THE PAYPAL ADDRESS MUST EXIST FIRST.
 * That ordering is deliberate rather than incidental: the question is asked AT
 * PAYOUT-ACCOUNT SETUP, in the same card, and an answer stored for someone with
 * nowhere to be paid would be an answer about a payment that cannot happen.
 * `NO_ACCOUNT` is a clean refusal rather than a silent create, because creating
 * the row here would need a destination this function does not have.
 *
 * ⚠️ CHANGING THE ANSWER DOES **NOT** INVALIDATE AN ALREADY-FILED FORM, and
 * that is on purpose: the filed certificate records what was true when the
 * payment was made, which is the entire protective value of collecting it. A
 * residency flip means the NEXT form should be a different one; it cannot
 * rewrite the last one. `lib/editor/tax-form.ts` surfaces the mismatch.
 */
export async function setEditorTaxResidency(
  editorUserId: string,
  usPerson: unknown,
  client: PrismaOrTx = prisma,
): Promise<SetEditorTaxResidencyResult> {
  if (typeof usPerson !== "boolean") {
    return {
      ok: false,
      refusal: "NOT_A_BOOLEAN",
      error: "Answer yes or no: are you a US person?",
    };
  }

  // updateMany, not update: `update` THROWS on a missing row, and "you have not
  // added a PayPal address yet" is a refusal an editor can act on, not a 500.
  const updated = await client.editorPayoutAccount.updateMany({
    where: { userId: editorUserId },
    data: { usPerson },
  });
  if (updated.count === 0) {
    return {
      ok: false,
      refusal: "NO_ACCOUNT",
      error:
        "Add your payout email first: the tax question is part of setting up " +
        "where you get paid.",
    };
  }

  return { ok: true, view: await getEditorPayoutAccountView(editorUserId, client) };
}

/**
 * The MASKED view of an editor's destination. This is what every route
 * response is built from — the ciphertext column is not even selected, so a
 * handler cannot accidentally spread it into a body.
 */
export async function getEditorPayoutAccountView(
  editorUserId: string,
  client: PrismaOrTx = prisma,
): Promise<EditorPayoutAccountView> {
  const row = await client.editorPayoutAccount.findUnique({
    where: { userId: editorUserId },
    // ⚠️ `paypalEmailEncrypted` is ABSENT ON PURPOSE. Not selecting it is a
    // stronger guarantee than selecting-and-deleting: there is no variable
    // holding it for a later `...spread` to pick up. `usPerson` IS selected:
    // it is a yes/no self-declaration, not PII, and every surface that decides
    // which tax form to serve needs it.
    select: {
      payoutMethod: true,
      paypalEmailMasked: true,
      version: true,
      updatedAt: true,
      usPerson: true,
    },
  });
  if (!row) {
    return {
      configured: false,
      paypalEmailMasked: null,
      version: null,
      updatedAt: null,
      usPerson: null,
    };
  }
  return {
    configured: true,
    payoutMethod: row.payoutMethod ?? "PAYPAL",
    paypalEmailMasked: row.paypalEmailMasked,
    version: row.version,
    updatedAt: row.updatedAt,
    usPerson: row.usPerson,
  };
}

/**
 * ⚠️ THE ONLY PLAINTEXT EXIT IN THIS LANE. Named verbosely so it is greppable
 * and so no one reaches for it casually.
 *
 * The owner has to type the address into PayPal by hand, so his notification
 * email must contain the real one. Everything else — every route response,
 * every admin table, every log line — uses the mask.
 *
 * Takes the CIPHERTEXT already read by the caller rather than a userId, so this
 * function performs no query of its own and cannot be turned into "just fetch
 * and decrypt this editor's address" by a future caller with only an id.
 */
export function revealPayPalEmailForOwnerNotification(ciphertext: string): string {
  return decrypt(ciphertext);
}

/**
 * Re-derive a mask from a stored plaintext. Used only where a row predates the
 * stored mask or a manual fix left it blank — never as the normal read path.
 */
export function maskStoredPayPalEmail(email: string): string {
  return maskPayPalEmail(email);
}
