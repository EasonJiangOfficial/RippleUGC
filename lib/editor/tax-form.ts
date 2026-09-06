/**
 * lib/editor/tax-form.ts — THE SIGNED CERTIFICATE. THE MOST SENSITIVE ARTEFACT
 * IN THIS PRODUCT, AND THE ONLY MODULE THAT MAY READ ITS STORAGE KEY.
 *
 * Owner, 2026-08-09, verbatim: *"can I just send them a form through ripple and
 * they have to fill it out and reupload it into ripple and we're good"*. He also
 * said his editors are in the PHILIPPINES.
 *
 * ═══ WHY THE FORM IS COLLECTED **BEFORE** THE FIRST PAYMENT ════════════════
 * That is the entire protective value. A W-8BEN is not filed with the IRS — the
 * PAYER keeps it on file, and what it buys is a contemporaneous record that the
 * payment was correctly treated AT THE TIME IT WAS MADE. Collected afterwards
 * it documents nothing about the payments that already happened. So the gate is
 * on the WITHDRAWAL REQUEST (`lib/editor/withdrawal.ts`), in exactly the same
 * refusal shape as the owner's 10-credit floor — not a banner, not a nag.
 *
 * ═══ ⛔ WHAT THIS MODULE IS NOT ════════════════════════════════════════════
 * It takes NO tax position. It runs NO year-to-date accumulator and produces NO
 * 1099 — that only bites on the US-person branch, needs a definition of "paid"
 * this product does not have (the owner PayPals people by hand and
 * `EditorEarning` stays RECORDED), and building it would mean inventing a tax
 * position. FLAGGED for the owner's accountant, not half-built here. It moves no
 * money, imports no payout rail and calls no provider.
 *
 * ═══ WHO MAY SEE WHAT ══════════════════════════════════════════════════════
 *   · the EDITOR who owns it   → THAT a form is on file, which one, and when.
 *                                NEVER the key. NEVER a download of their own
 *                                document (they have the file they uploaded;
 *                                minting them a URL only widens the surface).
 *   · an ADMIN, in a LIST      → THAT a form is on file, which one, and when.
 *                                `listEditorTaxFormSummaries` cannot return the
 *                                key: it does not select it.
 *   · an ADMIN, ONE AT A TIME  → a SHORT-LIVED signed GET, minted server-side,
 *                                and the retrieval is LOGGED with who did it.
 *                                `revealEditorTaxFormForAdmin` is the ONE exit
 *                                and is named so it is greppable.
 *   · anybody else             → nothing.
 *
 * ═══ ⚠️ THE STORAGE KEY IS THE SECRET — READ tax-form-catalog.ts ═══════════
 * The media bucket still carries an unconditional public-read grant
 * (`lib/storage-url.ts`, verified 2026-07-25, lockdown PLANNED NOT DONE), so
 * anyone holding a key can fetch the object with no credentials. That is WRONG
 * for this file and it is stated plainly rather than shipped quietly: the key is
 * therefore unguessable, never disclosed to any client, and listed in both
 * `EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS` and `.semgrep`'s
 * credential-field-select. Obscurity is not authorisation; the real fix is the
 * bucket lockdown and it is an OWNER action in the unit report.
 *
 * lib-only + WORKER-SAFE: Prisma + two pure helper modules. No Next imports.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  EDITOR_TAX_FORM_FILED_STATUS,
  EDITOR_TAX_FORM_PENDING_STATUS,
  EDITOR_TAX_FORM_SUPERSEDED_STATUS,
  MAX_TAX_FORM_BYTES,
  allowedTaxFormTypes,
  isAllowedTaxFormContentType,
  isEditorTaxFormType,
  isOwnedEditorTaxFormPath,
  normaliseTaxFormContentType,
  requiredTaxFormType,
  taxFormLinks,
  type EditorTaxFormLinks,
  type EditorTaxFormType,
} from "./tax-form-catalog";
import { getEditorPayoutAccountView } from "./payout-account";

type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

/**
 * Prisma `select` for a tax-form row that is SAFE to serialise.
 *
 * ⚠️ `formStoragePath` IS ABSENT ON PURPOSE, and that absence is the single
 * most important line in this file. Not selecting it is stronger than
 * selecting-and-deleting: there is no variable holding the key for a later
 * `...spread` to pick up. The ONE place it is selected is
 * `revealEditorTaxFormForAdmin`.
 */
const TAX_FORM_VIEW_SELECT = {
  id: true,
  formType: true,
  status: true,
  contentType: true,
  sizeBytes: true,
  uploadedAt: true,
  supersededAt: true,
  createdAt: true,
} as const;

/** What a CLIENT may know about a filed certificate. Note what is absent. */
export interface EditorTaxFormView {
  readonly id: string;
  readonly formType: EditorTaxFormType;
  /** "W-8BEN" — the human spelling. */
  readonly label: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly uploadedAt: Date;
}

/** Everything a surface needs to render the tax step, for ONE editor. */
export interface EditorTaxFormStatusView {
  /** The editor's own answer to "are you a US person?"; null = not asked yet. */
  readonly usPerson: boolean | null;
  /** Which certificate they owe. Null until the question is answered. */
  readonly requiredFormType: EditorTaxFormType | null;
  /** W-8BEN first, W-8BEN-E beside it, for a non-US editor. */
  readonly allowedFormTypes: readonly EditorTaxFormType[];
  /** IRS links for each allowed type. Ripple hosts no PDF — see the catalog. */
  readonly links: readonly EditorTaxFormLinks[];
  /** The certificate on file, or null. */
  readonly filed: EditorTaxFormView | null;
  /** True when a withdrawal may be requested as far as TAX is concerned. */
  readonly satisfied: boolean;
  /**
   * True when a form IS on file but the residency answer has since changed so
   * that it is no longer one of the allowed types. NOT a block — the filed form
   * still records what was true when it was filed, which is the point — but the
   * editor is asked to file the new one.
   */
  readonly filedFormMismatch: boolean;
}

function toView(row: {
  id: string;
  formType: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: Date | null;
}): EditorTaxFormView {
  const formType = row.formType as EditorTaxFormType;
  return {
    id: row.id,
    formType,
    label: taxFormLinks(formType).label,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    // A FILED row always has this (`EditorTaxForm_filed_requires_upload`); the
    // fallback exists so a hand-repaired row cannot crash a payout screen.
    uploadedAt: row.uploadedAt ?? new Date(0),
  };
}

/**
 * The editor's tax step, end to end. Read-only, scoped to their OWN row.
 *
 * Two queries rather than a join: the residency answer lives on
 * `EditorPayoutAccount` (it is part of payout-account setup and is read by
 * every payout surface) while the certificate lives here, and keeping them
 * apart is what stops a broad account read from ever touching the form table.
 */
export async function getEditorTaxFormStatus(
  editorUserId: string,
  client: PrismaOrTx = prisma,
): Promise<EditorTaxFormStatusView> {
  const [account, filedRow] = await Promise.all([
    getEditorPayoutAccountView(editorUserId, client),
    client.editorTaxForm.findFirst({
      where: { userId: editorUserId, status: EDITOR_TAX_FORM_FILED_STATUS },
      orderBy: { uploadedAt: "desc" },
      select: TAX_FORM_VIEW_SELECT,
    }),
  ]);

  const usPerson = account.usPerson;
  const allowed = usPerson === null ? [] : allowedTaxFormTypes(usPerson);
  const filed = filedRow ? toView(filedRow) : null;
  const filedFormMismatch =
    filed !== null && allowed.length > 0 && !allowed.includes(filed.formType);

  return {
    usPerson,
    requiredFormType: usPerson === null ? null : requiredTaxFormType(usPerson),
    allowedFormTypes: allowed,
    links: allowed.map(taxFormLinks),
    filed,
    // BOTH halves are required. A form with no residency answer is a document
    // nobody decided was the right one; a residency answer with no form is a
    // claim with no certificate behind it.
    //
    // ═══ AND THE FORM HAS TO BE THE RIGHT ONE — editing-assignment-08 ═════
    //
    // ⚠️ THIS OBJECT USED TO REPORT `satisfied: true` AND `filedFormMismatch:
    // true` FOR THE SAME ROW, and the gate read only the first. An editor who
    // filed a W9 and later answered "I am not a US person" passed the tax step
    // and was admitted to claim: `getEditorTaxFormStatus` said satisfied, and
    // `lib/editor/withdrawal.ts` reads the SAME field before authorising money
    // out. The state is reachable from the product, not theoretical —
    // `setEditorTaxResidency` (lib/editor/payout-account.ts) updates
    // `usPerson` and deliberately does NOT supersede the certificate, so the
    // answer can be changed after the form is filed.
    //
    // Payouts are off today (`EDITOR_PAYOUTS_ENABLED = false`), so no money has
    // moved on a W9 held against a non-US person. That is the reason this is a
    // MINOR and not the reason to leave it: the gate it feeds is the one that
    // decides whether Ripple has the certificate it is legally holding.
    //
    // The owner's rule, 2026-08-14, is "a signed tax form OF THE REQUIRED TYPE
    // before an editor may accept jobs or be paid" — one predicate, so the
    // mismatch cannot be true while satisfied is.
    satisfied: usPerson !== null && filed !== null && !filedFormMismatch,
    filedFormMismatch,
  };
}

/**
 * THE GATE PREDICATE, and the id the withdrawal row snapshots.
 *
 * Returns the FILED form's id so `requestEditorWithdrawal` can pin the payment
 * to the exact certificate that was on file when it was authorised — the same
 * snapshot discipline the PayPal address already gets, and the thing that makes
 * "the payment was correctly treated at the time it was made" checkable years
 * later instead of merely asserted.
 */
export async function getFiledEditorTaxFormId(
  editorUserId: string,
  client: PrismaOrTx = prisma,
): Promise<string | null> {
  const row = await client.editorTaxForm.findFirst({
    where: { userId: editorUserId, status: EDITOR_TAX_FORM_FILED_STATUS },
    orderBy: { uploadedAt: "desc" },
    select: { id: true },
  });
  return row?.id ?? null;
}

export type BeginEditorTaxFormUploadRefusal =
  /** The "are you a US person?" question has not been answered. */
  | "RESIDENCY_UNANSWERED"
  /** Not one of the certificates this residency answer allows. */
  | "WRONG_FORM_TYPE"
  /** Not a PDF or a photo of one. */
  | "UNSUPPORTED_FILE"
  /** Over the 25 MB cap. */
  | "TOO_LARGE";

export type BeginEditorTaxFormUploadResult =
  | {
      readonly ok: true;
      /** The row id. This — never the key — is what the client gets back. */
      readonly uploadId: string;
      /**
       * ⚠️ SERVER-SIDE ONLY. Handed to the presigner and to nothing else. It
       * must never reach a response body; the route test asserts that.
       */
      readonly storagePath: string;
      readonly contentType: string;
      readonly sizeBytes: number;
      readonly formType: EditorTaxFormType;
    }
  | {
      readonly ok: false;
      readonly refusal: BeginEditorTaxFormUploadRefusal;
      readonly error: string;
    };

/**
 * Open ONE pending upload slot for this editor and hand back the key to sign.
 *
 * ⚠️ THE KEY IS MINTED HERE, NOT ACCEPTED FROM ANYWHERE. `storagePath` is
 * supplied by the CALLER only because generating a cuid2 is the route's job
 * (this module stays free of a random source so it is deterministic in tests) —
 * and it is re-judged by `isOwnedEditorTaxFormPath` before it is stored, so a
 * caller cannot smuggle in a key outside the tax-form namespace and later have
 * an admin handed a signed download of somebody else's object.
 *
 * Any earlier PENDING row for this editor is SUPERSEDED first, so an abandoned
 * upload cannot later be confirmed. Its bytes (if any ever landed) are left in
 * the bucket — see the unit report's owner action for the lifecycle rule.
 *
 * NEVER THROWS for a business refusal. A database failure DOES throw.
 */
export async function beginEditorTaxFormUpload(
  editorUserId: string,
  input: {
    readonly formType: unknown;
    readonly contentType: string;
    readonly sizeBytes: number;
    readonly storagePath: string;
  },
  client: PrismaOrTx = prisma,
): Promise<BeginEditorTaxFormUploadResult> {
  const account = await getEditorPayoutAccountView(editorUserId, client);
  if (account.usPerson === null) {
    return {
      ok: false,
      refusal: "RESIDENCY_UNANSWERED",
      error:
        "Answer the tax question first: whether you are a US person decides " +
        "which form you need to send back.",
    };
  }

  const allowed = allowedTaxFormTypes(account.usPerson);
  if (!isEditorTaxFormType(input.formType) || !allowed.includes(input.formType)) {
    return {
      ok: false,
      refusal: "WRONG_FORM_TYPE",
      error:
        `Upload a ${allowed.map((t) => taxFormLinks(t).label).join(" or ")}: ` +
        `that is the form your answer to the US-person question calls for.`,
    };
  }

  const contentType = normaliseTaxFormContentType(input.contentType);
  if (!isAllowedTaxFormContentType(contentType)) {
    return {
      ok: false,
      refusal: "UNSUPPORTED_FILE",
      error:
        "Send the signed form as a PDF, or a clear photo of it (JPEG, PNG or " +
        "HEIC).",
    };
  }
  if (
    !Number.isInteger(input.sizeBytes) ||
    input.sizeBytes <= 0 ||
    input.sizeBytes > MAX_TAX_FORM_BYTES
  ) {
    return {
      ok: false,
      refusal: "TOO_LARGE",
      error: `That file is too large. The limit is ${Math.floor(
        MAX_TAX_FORM_BYTES / (1024 * 1024),
      )} MB.`,
    };
  }
  if (!isOwnedEditorTaxFormPath(input.storagePath)) {
    // Not reachable from a client — the caller mints this — so it is a
    // programming error, not a user error, and it throws rather than refusing.
    throw new Error(
      "beginEditorTaxFormUpload: storagePath is outside the tax-form namespace",
    );
  }

  // An abandoned pending slot must not stay confirmable. Superseded, not
  // deleted: the row is the only record that a key was ever minted.
  await client.editorTaxForm.updateMany({
    where: { userId: editorUserId, status: EDITOR_TAX_FORM_PENDING_STATUS },
    data: {
      status: EDITOR_TAX_FORM_SUPERSEDED_STATUS,
      supersededAt: new Date(),
    },
  });

  const row = await client.editorTaxForm.create({
    data: {
      userId: editorUserId,
      formType: input.formType,
      status: EDITOR_TAX_FORM_PENDING_STATUS,
      formStoragePath: input.storagePath,
      // DECLARED values. Replaced with the object's REAL ones at confirm time —
      // a client-claimed size and type secure nothing on their own.
      contentType,
      sizeBytes: input.sizeBytes,
    },
    select: { id: true },
  });

  return {
    ok: true,
    uploadId: row.id,
    storagePath: input.storagePath,
    contentType,
    sizeBytes: input.sizeBytes,
    formType: input.formType,
  };
}

export type ConfirmEditorTaxFormRefusal =
  /** No PENDING row with that id belongs to this editor. */
  | "NOT_PENDING"
  /** The presigned PUT never happened, or the object is gone. */
  | "NO_BYTES"
  /** The stored object is not what was declared. */
  | "UNSUPPORTED_FILE"
  | "TOO_LARGE";

export type ConfirmEditorTaxFormResult =
  | { readonly ok: true; readonly filed: EditorTaxFormView }
  | {
      readonly ok: false;
      readonly refusal: ConfirmEditorTaxFormRefusal;
      readonly error: string;
    };

/**
 * The bytes landed — record the certificate as FILED.
 *
 * `observed` is what the STORAGE LAYER says about the stored object (the
 * caller `headObject`s it), never what the browser claimed. The same lesson
 * `createSignedUploadUrl`'s docblock records: a validated size that never
 * enters the signed operation, and a content type that is only ever a client
 * claim, secure nothing.
 *
 * ═══ THE ORDER OF THE TWO WRITES IS THE SAFE ONE ═══════════════════════════
 * SUPERSEDE the old FILED row FIRST, then flip this one to FILED. A crash
 * between them leaves the editor with NO filed form — which BLOCKS withdrawals
 * until they re-upload. The other order would leave two FILED rows, which the
 * partial unique index would reject anyway, and a moment where the gate could
 * be passed by a stale certificate. Fail closed, on the side of asking again.
 *
 * ⚠️ THE SUPERSEDED ROW AND ITS OBJECT ARE **KEPT FOREVER**. Deleting them
 * would destroy the evidence for payments already authorised against that
 * certificate — `EditorWithdrawalRequest.taxFormId` points at it — which is
 * precisely the record this whole lane exists to create.
 */
export async function confirmEditorTaxFormUpload(
  editorUserId: string,
  uploadId: string,
  observed: { readonly contentType: string | null; readonly sizeBytes: number | null },
  client: PrismaOrTx = prisma,
): Promise<ConfirmEditorTaxFormResult> {
  const pending = await client.editorTaxForm.findFirst({
    // ⛔ SCOPED TO THE SESSION EDITOR. Confirming somebody else's pending
    // upload would attach their document to your account (or yours to theirs).
    where: {
      id: uploadId,
      userId: editorUserId,
      status: EDITOR_TAX_FORM_PENDING_STATUS,
    },
    select: { id: true, formType: true },
  });
  if (!pending) {
    return {
      ok: false,
      refusal: "NOT_PENDING",
      error:
        "That upload has expired or was already used. Start the upload again.",
    };
  }

  if (observed.sizeBytes === null || observed.sizeBytes <= 0) {
    return {
      ok: false,
      refusal: "NO_BYTES",
      error: "The file did not finish uploading. Try again.",
    };
  }
  if (observed.sizeBytes > MAX_TAX_FORM_BYTES) {
    return {
      ok: false,
      refusal: "TOO_LARGE",
      error: `That file is too large. The limit is ${Math.floor(
        MAX_TAX_FORM_BYTES / (1024 * 1024),
      )} MB.`,
    };
  }
  const contentType = normaliseTaxFormContentType(observed.contentType ?? "");
  if (!isAllowedTaxFormContentType(contentType)) {
    return {
      ok: false,
      refusal: "UNSUPPORTED_FILE",
      error:
        "That file is not a PDF or a photo. Send the signed form as a PDF, " +
        "JPEG, PNG or HEIC.",
    };
  }

  const now = new Date();

  // FIRST: retire whatever was on file. See the header for why this order.
  await client.editorTaxForm.updateMany({
    where: {
      userId: editorUserId,
      status: EDITOR_TAX_FORM_FILED_STATUS,
    },
    data: {
      status: EDITOR_TAX_FORM_SUPERSEDED_STATUS,
      supersededAt: now,
    },
  });

  // THEN: this one becomes the certificate on file. CAS on PENDING so a
  // double-confirm produces exactly one FILED row.
  const filed = await client.editorTaxForm.updateMany({
    where: { id: pending.id, status: EDITOR_TAX_FORM_PENDING_STATUS },
    data: {
      status: EDITOR_TAX_FORM_FILED_STATUS,
      uploadedAt: now,
      // The OBSERVED values overwrite the declared ones.
      contentType,
      sizeBytes: observed.sizeBytes,
    },
  });
  if (filed.count === 0) {
    return {
      ok: false,
      refusal: "NOT_PENDING",
      error:
        "That upload has expired or was already used. Start the upload again.",
    };
  }

  return {
    ok: true,
    filed: toView({
      id: pending.id,
      formType: pending.formType,
      contentType,
      sizeBytes: observed.sizeBytes,
      uploadedAt: now,
    }),
  };
}

/** One row of the ADMIN's per-editor tax overview. NO KEY, EVER. */
export interface AdminEditorTaxFormRow {
  readonly editorUserId: string;
  readonly editor: { readonly name: string | null; readonly email: string };
  readonly usPerson: boolean | null;
  readonly onFile: boolean;
  readonly formType: EditorTaxFormType | null;
  readonly label: string | null;
  readonly uploadedAt: Date | null;
}

/**
 * ADMIN: which editors have a certificate on file.
 *
 * ⛔ A LIST RESPONSE CARRIES PRESENCE, NEVER CONTENT. `formStoragePath` is not
 * selected, no signed URL is minted, and nothing here reads a byte of a
 * document. Retrieving one is a separate, single-subject, LOGGED action
 * (`revealEditorTaxFormForAdmin`) — because a list is the surface that gets
 * screenshotted, cached, and pasted into a support thread, and because "who
 * looked at whose tax document" has to be answerable.
 *
 * The set of editors is derived from `EditorPayoutAccount`, not from
 * `EditorProfile`: this table answers "who is set up to be paid", which is
 * exactly the population that needs a form before a payment.
 */
export async function listEditorTaxFormSummaries(
  options: { readonly take?: number } = {},
  client: PrismaOrTx = prisma,
): Promise<ReadonlyArray<AdminEditorTaxFormRow>> {
  const take = options.take ?? 200;
  const accounts = await client.editorPayoutAccount.findMany({
    orderBy: { createdAt: "asc" },
    take,
    select: {
      userId: true,
      usPerson: true,
      user: { select: { name: true, email: true } },
    },
  });
  if (accounts.length === 0) return [];

  const forms = await client.editorTaxForm.findMany({
    where: {
      userId: { in: accounts.map((a) => a.userId) },
      status: EDITOR_TAX_FORM_FILED_STATUS,
    },
    // ⚠️ PRESENCE ONLY. `formStoragePath` is absent, so this query cannot leak
    // a key even if a future handler spreads the whole row.
    select: { userId: true, formType: true, uploadedAt: true },
  });
  const byUser = new Map(forms.map((f) => [f.userId, f]));

  return accounts.map((a) => {
    const form = byUser.get(a.userId);
    const formType = (form?.formType as EditorTaxFormType | undefined) ?? null;
    return {
      editorUserId: a.userId,
      editor: a.user,
      usPerson: a.usPerson,
      onFile: form !== undefined,
      formType,
      label: formType ? taxFormLinks(formType).label : null,
      uploadedAt: form?.uploadedAt ?? null,
    };
  });
}

export type RevealEditorTaxFormResult =
  | {
      readonly ok: true;
      readonly formId: string;
      readonly formType: EditorTaxFormType;
      readonly label: string;
      readonly contentType: string;
      /** ⚠️ SERVER-SIDE ONLY — handed to the signer, never to a body. */
      readonly storagePath: string;
    }
  | { readonly ok: false; readonly refusal: "NOT_FOUND"; readonly error: string };

/**
 * ⚠️ THE ONLY EXIT FOR A TAX DOCUMENT'S STORAGE KEY. Named verbosely so it is
 * greppable and so nobody reaches for it casually. ADMIN-ONLY BY CONTRACT: it
 * takes no acting-user check of its own, exactly like
 * `revealPayPalEmailForOwnerNotification`, and its ONE caller is behind
 * `requireAdmin()`.
 *
 * It returns the KEY, not a URL: minting the signed GET is the route's job, so
 * this module needs no storage import and stays worker-safe, and there is no
 * function anywhere that turns a user id straight into a fetchable link.
 *
 * ⚠️ IT DOES NOT LOG. Logging is `recordEditorTaxFormAccess`, called by the
 * route WITH the acting admin. Two functions rather than one because the log
 * must record WHO, and this module deliberately has no notion of a session.
 * The route test asserts the pair is always used together.
 *
 * `formId` selects a SPECIFIC certificate (including a SUPERSEDED one) so the
 * owner can retrieve the form that was on file when a given payment was made.
 * Omit it for whatever is currently FILED.
 */
export async function revealEditorTaxFormForAdmin(
  editorUserId: string,
  formId: string | null,
  client: PrismaOrTx = prisma,
): Promise<RevealEditorTaxFormResult> {
  const row = await client.editorTaxForm.findFirst({
    where: {
      userId: editorUserId,
      ...(formId
        ? { id: formId }
        : { status: EDITOR_TAX_FORM_FILED_STATUS }),
    },
    orderBy: { createdAt: "desc" },
    // The ONE place `formStoragePath` is selected in the whole repo.
    select: {
      id: true,
      formType: true,
      status: true,
      contentType: true,
      formStoragePath: true,
    },
  });
  // A PENDING row has no confirmed bytes; handing back its key would sign a URL
  // for an object that may not exist, or may be a half-finished upload.
  if (!row || row.status === EDITOR_TAX_FORM_PENDING_STATUS) {
    return {
      ok: false,
      refusal: "NOT_FOUND",
      error: "No tax form is on file for that editor.",
    };
  }
  const formType = row.formType as EditorTaxFormType;
  return {
    ok: true,
    formId: row.id,
    formType,
    label: taxFormLinks(formType).label,
    contentType: row.contentType,
    storagePath: row.formStoragePath,
  };
}

/**
 * APPEND-ONLY: record that a named human looked at a named editor's tax
 * document.
 *
 * ⚠️ NO FOREIGN KEY ON `viewedByUserId`, AND THE EMAIL IS SNAPSHOTTED. An
 * access log whose subject can be erased by deleting a user row is not an
 * access log. `ON DELETE SET NULL` (which the withdrawal table uses for
 * `settledBy`, correctly, because there the record is about the MONEY) would
 * turn "the owner opened Juan's W-8BEN" into "somebody did". So the id is a
 * plain column and the email is copied in at write time.
 *
 * Best-effort BY CONTRACT — see the caller. This never throws: a logging
 * failure must not be the thing that stops an admin reading a document they are
 * entitled to read, and the route reports whether the log was written.
 */
export async function recordEditorTaxFormAccess(
  input: {
    readonly taxFormId: string;
    readonly editorUserId: string;
    readonly viewedByUserId: string;
    readonly viewedByEmail: string;
  },
  client: PrismaOrTx = prisma,
): Promise<{ readonly logged: boolean }> {
  try {
    await client.editorTaxFormAccess.create({
      data: {
        taxFormId: input.taxFormId,
        editorUserId: input.editorUserId,
        viewedByUserId: input.viewedByUserId,
        viewedByEmail: input.viewedByEmail,
      },
      select: { id: true },
    });
    return { logged: true };
  } catch {
    return { logged: false };
  }
}

/** One access-log line, as an admin surface may see it. */
export interface EditorTaxFormAccessRow {
  readonly id: string;
  readonly viewedByEmail: string;
  readonly viewedAt: Date;
}

/**
 * ADMIN: who has read this editor's tax documents, newest first.
 *
 * The log is the counterweight to the retrieval existing at all: a document
 * this sensitive should be readable, and every read should be visible.
 */
export async function listEditorTaxFormAccesses(
  editorUserId: string,
  options: { readonly take?: number } = {},
  client: PrismaOrTx = prisma,
): Promise<ReadonlyArray<EditorTaxFormAccessRow>> {
  const rows = await client.editorTaxFormAccess.findMany({
    where: { editorUserId },
    orderBy: { viewedAt: "desc" },
    take: options.take ?? 50,
    select: { id: true, viewedByEmail: true, viewedAt: true },
  });
  return rows.map((r) => ({
    id: r.id,
    viewedByEmail: r.viewedByEmail,
    viewedAt: r.viewedAt,
  }));
}
