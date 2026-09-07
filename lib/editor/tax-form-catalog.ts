/**
 * lib/editor/tax-form-catalog.ts — WHICH TAX FORM AN EDITOR OWES, WHERE THE
 * BLANK ONE LIVES, AND WHAT THEIR SIGNED COPY MAY BE. PURE: no Prisma, no
 * crypto, no Next, no I/O.
 *
 * Owner, 2026-08-09, verbatim: *"can I just send them a form through ripple and
 * they have to fill it out and reupload it into ripple and we're good"*. He also
 * said his editors are in the PHILIPPINES.
 *
 * ═══ ⚠️ THIS FILE TAKES NO TAX POSITION, AND MUST NOT START ════════════════
 * It encodes ONE structural fact that is not a judgement call: the IRS has
 * different certificates for a US person and for a foreign person, and a payer
 * keeps the foreign one ON FILE rather than filing it with the IRS.
 *
 *   · a NON-US individual performing work outside the US  → Form W-8BEN
 *   · a NON-US ENTITY (they invoice through a company)    → Form W-8BEN-E
 *   · a US person                                         → Form W-9
 *
 * Everything downstream of that — whether a particular editor is a US person,
 * whether PayPal's own reporting already covers the payments, whether a 1099 is
 * ever owed — is the OWNER'S ACCOUNTANT'S CALL AND NOT THIS CODE'S. The single
 * question the product asks is a SELF-DECLARATION by the editor, which is
 * exactly what the real forms are: the editor certifies their own status and
 * signs it. Ripple stores the certificate; it does not evaluate it.
 *
 * ⛔ NO YTD ACCUMULATOR AND NO 1099 REPORTING LIVES HERE, DELIBERATELY. The
 * $600/yr threshold only bites on the US-person branch, it needs a definition
 * of "paid" this product does not yet have (the owner PayPals people by hand;
 * `EditorEarning` stays RECORDED — see lib/editor/withdrawal.ts), and building
 * it would mean inventing a tax position. It is FLAGGED in the unit report as
 * an owner decision, not half-built here.
 *
 * ═══ THE BLANK FORMS ARE LINKED, NOT HOSTED ════════════════════════════════
 * Ripple ships no PDF. Fabricating a tax form — even a faithful-looking one —
 * would be the worst possible outcome of this lane: an editor would sign a
 * document that is not the IRS's, and the payer's file would contain something
 * that is not a W-8BEN. So the "download the form" action opens the IRS's OWN
 * canonical PDF over HTTPS, and the copy says so in as many words.
 *
 * The URLs below are the IRS's stable `irs.gov/pub/irs-pdf/` slots (`f…` = the
 * form, `i…` = its instructions), plus the human landing page. They were
 * verified to answer 200 with `application/pdf` on 2026-08-12. `taxFormLinks`
 * is the ONE place they are written down.
 */

/**
 * The certificates this product knows about. Bounded here AND by a DB CHECK
 * (`EditorTaxForm_formType_allowed`) so an unreviewed fourth value cannot be
 * written even by raw SQL.
 */
export const EDITOR_TAX_FORM_TYPES = ["W8BEN", "W8BENE", "W9"] as const;
export type EditorTaxFormType = (typeof EDITOR_TAX_FORM_TYPES)[number];

/** Row lifecycle. See lib/editor/tax-form.ts for what each transition means. */
export const EDITOR_TAX_FORM_STATUSES = [
  /** A presigned upload was minted; the bytes have not been confirmed. */
  "PENDING",
  /** The signed copy is on file. THIS is what unblocks a withdrawal. */
  "FILED",
  /** Replaced by a newer FILED form. Kept forever — see below. */
  "SUPERSEDED",
] as const;
export type EditorTaxFormStatus = (typeof EDITOR_TAX_FORM_STATUSES)[number];

export const EDITOR_TAX_FORM_PENDING_STATUS = "PENDING" as const;
export const EDITOR_TAX_FORM_FILED_STATUS = "FILED" as const;
export const EDITOR_TAX_FORM_SUPERSEDED_STATUS = "SUPERSEDED" as const;

/**
 * ONE public link set per form. `blankFormUrl` is what the editor downloads,
 * fills in and signs; `instructionsUrl` is the IRS's own instructions, which
 * are the only safe answer to "how do I fill this in?" that Ripple can give.
 */
export interface EditorTaxFormLinks {
  readonly formType: EditorTaxFormType;
  /** "W-8BEN" — the human spelling, with the hyphens the IRS uses. */
  readonly label: string;
  readonly blankFormUrl: string;
  readonly instructionsUrl: string;
  /** The IRS's human-readable page about the form. */
  readonly aboutUrl: string;
  /** One sentence naming WHO files it. Not advice — a description. */
  readonly who: string;
}

const LINKS: Readonly<Record<EditorTaxFormType, EditorTaxFormLinks>> = {
  W8BEN: {
    formType: "W8BEN",
    label: "W-8BEN",
    blankFormUrl: "https://www.irs.gov/pub/irs-pdf/fw8ben.pdf",
    instructionsUrl: "https://www.irs.gov/pub/irs-pdf/iw8ben.pdf",
    aboutUrl: "https://www.irs.gov/forms-pubs/about-form-w-8-ben",
    who: "An individual who is not a US person.",
  },
  W8BENE: {
    formType: "W8BENE",
    label: "W-8BEN-E",
    blankFormUrl: "https://www.irs.gov/pub/irs-pdf/fw8bene.pdf",
    instructionsUrl: "https://www.irs.gov/pub/irs-pdf/iw8bene.pdf",
    aboutUrl: "https://www.irs.gov/forms-pubs/about-form-w-8-ben-e",
    who: "A company or other entity that is not a US person.",
  },
  W9: {
    formType: "W9",
    label: "W-9",
    blankFormUrl: "https://www.irs.gov/pub/irs-pdf/fw9.pdf",
    instructionsUrl: "https://www.irs.gov/pub/irs-pdf/iw9.pdf",
    aboutUrl: "https://www.irs.gov/forms-pubs/about-form-w-9",
    who: "A US person (US citizen, resident, or US-formed entity).",
  },
};

/** The IRS host every blank-form link must be on. Nothing else is acceptable. */
export const IRS_FORM_HOST = "www.irs.gov";

export function taxFormLinks(formType: EditorTaxFormType): EditorTaxFormLinks {
  return LINKS[formType];
}

export function isEditorTaxFormType(value: unknown): value is EditorTaxFormType {
  return (
    typeof value === "string" &&
    (EDITOR_TAX_FORM_TYPES as readonly string[]).includes(value)
  );
}

/**
 * THE ONE QUESTION. Given the editor's own answer to "are you a US person?",
 * which certificates may they file?
 *
 * The FIRST entry is the default the UI serves. A non-US editor gets W-8BEN
 * (the individual form — the owner's editors are people in the Philippines, not
 * companies) with W-8BEN-E available beside it, because offering only the
 * individual form would quietly mis-document anyone who invoices through a
 * company, and asking a second question up front would tax every editor with a
 * distinction that applies to almost none of them.
 */
export function allowedTaxFormTypes(
  usPerson: boolean,
): readonly EditorTaxFormType[] {
  return usPerson ? (["W9"] as const) : (["W8BEN", "W8BENE"] as const);
}

/** The certificate served by default for this residency answer. */
export function requiredTaxFormType(usPerson: boolean): EditorTaxFormType {
  return allowedTaxFormTypes(usPerson)[0];
}

/**
 * What an editor may upload as their signed copy.
 *
 * A PDF is the expected artefact (they downloaded a PDF). Photographs are
 * accepted because the realistic flow for someone without a scanner is to
 * print, sign, and photograph it with a phone — refusing that would leave a
 * payment blocked over file format, which is a worse outcome than a JPEG.
 *
 * ⛔ NOTHING EXECUTABLE, NOTHING ARCHIVED, NO SVG. An SVG is a script host and
 * this object is served back to an ADMIN's browser through a signed URL.
 */
export const EDITOR_TAX_FORM_CONTENT_TYPES: ReadonlySet<string> = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/heic",
]);

/** 25 MB. A phone photo of four pages fits; a video does not. */
export const MAX_TAX_FORM_BYTES = 25 * 1024 * 1024;

/** Extension for the SERVER-CHOSEN key. Never taken from the client filename. */
const EXTENSION_BY_TYPE: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/heic": "heic",
};

export function taxFormExtension(contentType: string): string {
  return EXTENSION_BY_TYPE[normaliseTaxFormContentType(contentType)] ?? "bin";
}

/** `application/pdf; charset=x` → `application/pdf`, lowercased. */
export function normaliseTaxFormContentType(raw: string): string {
  return raw.toLowerCase().split(";")[0].trim();
}

export function isAllowedTaxFormContentType(raw: string): boolean {
  return EDITOR_TAX_FORM_CONTENT_TYPES.has(normaliseTaxFormContentType(raw));
}

/**
 * ═══ ⚠️ THE STORAGE KEY IS THE SECRET, AND THAT IS NOT A CHOICE ════════════
 *
 * ── THE MEASUREMENT, CORRECTED 2026-08-10 — READ BOTH DATES ────────────────
 * 2026-07-25 (`lib/storage-url.ts`): the media bucket's policy carried an
 *   UNCONDITIONAL public-read grant to `Principal: "*"`, and 60/60 sampled
 *   objects answered 200 on the bare-bucket host WITH NO CREDENTIALS.
 * 2026-08-10 (session 019fde51, live against production, read-only): an
 *   UNAUTHENTICATED GET on a real object key now returns HTTP 403. The
 *   grant is gone. This lane was written against the July reading and its
 *   prose said "still true"; that sentence was stale by the time it merged
 *   and is corrected here rather than left to mislead.
 *
 * WHAT DID NOT CHANGE, AND IS WHY EVERY DEFENCE BELOW STAYS: all four
 * PublicAccessBlock settings on that bucket are still FALSE. Nothing
 * PREVENTS the grant coming back — one policy edit re-opens every object
 * written by the existing presign path. Turning those on is an owner
 * infrastructure action, not a code change, and until it happens the
 * secrecy of the key is the only thing standing between a policy mistake
 * and a document carrying an editor's full legal name, home address, date
 * of birth and foreign TIN. That is the single worst disclosure in this
 * product, so this path is built for the bad day, not for today's 403.
 *
 * ⚠️ DO NOT "simplify" this into either claim. It is NOT "the bucket is
 * public" (it is not, today) and it is NOT "the lockdown is done" (it is
 * not — the block settings are off). Both readings delete the reason the
 * code below looks paranoid.
 *
 * What this lane does, in order of strength:
 *
 *   1. THE KEY IS NEVER DISCLOSED. It is minted server-side, stored only in a
 *      column no browser-facing response selects, and never returned to ANY
 *      client — not the admin's, not the editor's own. The admin reads the
 *      document through a short-lived signed GET minted server-side, so the
 *      key never leaves the server at all. (`formStoragePath` is in
 *      `EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS` and in `.semgrep`'s
 *      credential-field-select, so a future handler that selects it into a
 *      response body is caught twice.)
 *   2. THE KEY IS NOT DERIVED FROM ANYTHING KNOWABLE. No user id, no email, no
 *      filename, no timestamp — two independent cuid2 tokens and a fixed name.
 *      A userId would be a terrible ingredient: `editorUserId` is already
 *      published in the admin withdrawal DTO, so a key containing it would be
 *      partially reconstructable from a response an admin's browser has held.
 *   3. THE FILENAME IS DISCARDED. `juan-dela-cruz-w8ben-signed.pdf` names the
 *      person in the key itself; the key is fixed as `form.<ext>` instead and
 *      the editor's own filename is never stored, logged, or echoed back.
 *
 * ⚠️ ITEM 1 IS OBSCURITY, NOT AUTHORISATION, AND IT IS NOT SUFFICIENT ON ITS
 * OWN — the 403 above does not change that, because a bucket that can be
 * re-opened by one policy edit is not an access control. It is the strongest
 * thing code in this repo can do. The real fix is infrastructure and belongs
 * to the owner: turn on all four PublicAccessBlock settings (so the grant
 * cannot come back), reach the bucket only through the CloudFront OAC, or put
 * this prefix in a separate, never-public bucket. Until one of those happens,
 * a leaked key is a leaked tax document. DO NOT write code that assumes the
 * lockdown has already happened.
 */
export const EDITOR_TAX_FORM_PREFIX = "editor-tax-forms";

/**
 * Build the storage key for one uploaded certificate.
 *
 * `token` MUST be freshly-generated, unguessable and server-side (a cuid2 pair
 * at the call site — this function stays pure so it can be tested without a
 * random source). It is NOT validated for entropy here; the single caller is
 * the presign route, and `isOwnedEditorTaxFormPath` re-judges the SHAPE of
 * whatever ends up stored.
 */
export function editorTaxFormStoragePath(
  token: string,
  contentType: string,
): string {
  return `${EDITOR_TAX_FORM_PREFIX}/${token}/form.${taxFormExtension(contentType)}`;
}

/**
 * True iff `storagePath` is inside the tax-form namespace and contains no
 * traversal. Same rejections as `isOwnedEditDeliveryPath`: `..` anywhere, a
 * leading `/`, backslashes (normalised into separators by some storage layers),
 * and NULs.
 *
 * ⚠️ DELIBERATELY NOT SCOPED TO A USER, BECAUSE THE KEY CARRIES NO USER. The
 * authorisation that a given key belongs to a given editor is the DATABASE ROW,
 * not the string: the confirm path never accepts a key from a client at all —
 * it accepts the id of a PENDING row it already scoped to the session editor.
 * This predicate is the second, shape-level check on a key this server minted.
 */
export function isOwnedEditorTaxFormPath(storagePath: string): boolean {
  if (!storagePath || storagePath.startsWith("/")) return false;
  if (storagePath.includes("..") || storagePath.includes("\\")) return false;
  if (storagePath.includes("\u0000")) return false;
  const prefix = `${EDITOR_TAX_FORM_PREFIX}/`;
  if (!storagePath.startsWith(prefix)) return false;
  return storagePath.length > prefix.length;
}

/** How long an admin's signed download of a tax document stays valid. */
export const TAX_FORM_DOWNLOAD_EXPIRY_SECONDS = 120;
