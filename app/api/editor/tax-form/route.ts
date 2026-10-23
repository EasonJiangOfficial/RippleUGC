/**
 * /api/editor/tax-form — THE EDITOR'S OWN TAX CERTIFICATE.
 *
 * Owner, 2026-08-09, verbatim: *"can I just send them a form through ripple and
 * they have to fill it out and reupload it into ripple and we're good"*. His
 * editors are in the PHILIPPINES.
 *
 *   GET  — which form they owe, WHERE THE BLANK ONE IS, and whether a signed
 *          copy is on file.
 *   PUT  — answer THE ONE QUESTION: are you a US person?
 *   POST — confirm an upload started at /api/editor/tax-form/upload-url.
 *
 * ═══ RIPPLE HOSTS NO BLANK FORM, AND SAYS SO ═══════════════════════════════
 * `blankFormUrl` points at the IRS's own PDF on `www.irs.gov`. Shipping a
 * fabricated tax form — even a faithful-looking one — would mean an editor
 * signs a document that is not the IRS's and the payer's file contains
 * something that is not a W-8BEN. The links are the one honest answer available
 * to code that must not invent a form.
 *
 * ═══ ⛔ SCOPED TO THE SESSION USER. ALWAYS. ═══════════════════════════════
 * `requireEditor()` resolves the acting editor from the SESSION and that id is
 * the only one any verb touches. A `userId` in a body is ignored entirely.
 *
 * ═══ ⛔ THE DOCUMENT NEVER COMES BACK — NOT EVEN TO ITS OWNER ══════════════
 * GET reports THAT a form is on file, which one, and when. It returns no key,
 * no signed URL and no bytes. The editor already has the file they uploaded, so
 * minting them a download would widen the surface for nothing; retrieval exists
 * only for the ADMIN who has to keep the certificate on file, is one editor at
 * a time, and is LOGGED (`/api/admin/editor-tax-forms`).
 *
 * ⛔ NO MONEY MOVES HERE. This route imports no payout rail; `sendEditorPayout`
 * gains no caller. Filing a form is not authorising a payment — it is what
 * UNBLOCKS an editor from ASKING for one (lib/editor/withdrawal.ts).
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { routeHandler } from "@/lib/api/json-boundary";
import { headObject } from "@/lib/storage";
import { prisma } from "@/lib/prisma";
import { setEditorTaxResidency } from "@/lib/editor/payout-account";
import {
  confirmEditorTaxFormUpload,
  getEditorTaxFormStatus,
} from "@/lib/editor/tax-form";
import {
  EDITOR_TAX_FORM_PENDING_STATUS,
  MAX_TAX_FORM_BYTES,
  type EditorTaxFormType,
} from "@/lib/editor/tax-form-catalog";

/** One blank form the editor may download. The URL is the IRS's, not ours. */
export interface EditorTaxFormLinkDto {
  formType: EditorTaxFormType;
  label: string;
  blankFormUrl: string;
  instructionsUrl: string;
  aboutUrl: string;
  who: string;
}

/**
 * What this route serialises. Exported (a TYPE only — Next allows that) so the
 * handlers below are checked against it and a shape change fails HERE rather
 * than in a client component that re-declares it.
 *
 * ⚠️ NOTE WHAT IS ABSENT: no storage key, no download URL, no filename, no
 * byte of the document.
 */
export interface EditorTaxFormStatusDto {
  usPerson: boolean | null;
  requiredFormType: EditorTaxFormType | null;
  allowedFormTypes: EditorTaxFormType[];
  forms: EditorTaxFormLinkDto[];
  onFile: boolean;
  filedFormType: EditorTaxFormType | null;
  filedLabel: string | null;
  filedAt: string | null;
  satisfied: boolean;
  filedFormMismatch: boolean;
  maxBytes: number;
}

async function statusBody(editorUserId: string): Promise<EditorTaxFormStatusDto> {
  const status = await getEditorTaxFormStatus(editorUserId);
  return {
    usPerson: status.usPerson,
    requiredFormType: status.requiredFormType,
    allowedFormTypes: [...status.allowedFormTypes],
    // The IRS's own links. Ripple hosts no PDF — see the header.
    forms: status.links.map((l) => ({
      formType: l.formType,
      label: l.label,
      blankFormUrl: l.blankFormUrl,
      instructionsUrl: l.instructionsUrl,
      aboutUrl: l.aboutUrl,
      who: l.who,
    })),
    // ⚠️ PRESENCE ONLY. No key, no URL, no bytes — not even for the editor who
    // uploaded it.
    onFile: status.filed !== null,
    filedFormType: status.filed?.formType ?? null,
    filedLabel: status.filed?.label ?? null,
    filedAt: status.filed?.uploadedAt.toISOString() ?? null,
    satisfied: status.satisfied,
    filedFormMismatch: status.filedFormMismatch,
    maxBytes: MAX_TAX_FORM_BYTES,
  };
}

/**
 * ⛔ ALL THREE HANDLERS PASS `allowIncompleteOnboarding` (2026-09-06).
 *
 * The tax certificate IS an onboarding step: `EditorOnboardingView` fetches
 * this route to draw its card, and `EditorTaxFormCard` PUTs the residency
 * answer and POSTs the filed upload. Without the flag `requireEditor()` 403s
 * an APPROVED-but-un-onboarded editor here, so /editor/onboarding rendered
 * "Could not load your tax form status. Refresh to try again." — advice that
 * could never work, because the refresh 403s identically. A gate that blocks
 * the step that clears it is a closed loop, not a gate.
 *
 * Safe: every handler below reads `userId` FROM THE SESSION and scopes on it.
 * The money door is NOT opened — `POST /api/editor/withdrawals` keeps the full
 * gate, so an un-onboarded editor still cannot take money out.
 */
async function getHandler() {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;
  return NextResponse.json(await statusBody(userId!));
}

/** THE ONE QUESTION. `usPerson` must be a real boolean — no coercion. */
async function putHandler(req: Request) {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const body = (await req.json().catch(() => null)) as
    | { usPerson?: unknown }
    | null;

  // ⚠️ `userId` is READ FROM THE SESSION. The body is destructured to exactly
  // one field on purpose.
  const result = await setEditorTaxResidency(userId!, body?.usPerson);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, refusal: result.refusal },
      { status: 400 },
    );
  }
  return NextResponse.json(await statusBody(userId!));
}

/**
 * The bytes landed — file the certificate.
 *
 * ⚠️ THE OBJECT IS RE-READ FROM STORAGE, and its REAL type and size are what
 * get recorded. The declared ones were a client claim; `headObject` is the same
 * re-verify the edit-delivery path does, and it is also how "the PUT never
 * actually happened" is detected instead of recording a certificate with no
 * bytes behind it.
 *
 * ⚠️ THE BODY CARRIES AN `uploadId`, NOT A KEY. The row is looked up scoped to
 * the session editor, so there is no string a caller can send that names
 * another editor's object.
 */
async function postHandler(req: Request) {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const body = (await req.json().catch(() => null)) as
    | { uploadId?: unknown }
    | null;
  const uploadId = typeof body?.uploadId === "string" ? body.uploadId.trim() : "";
  if (!uploadId || uploadId.length > 255) {
    return NextResponse.json({ error: "uploadId is required" }, { status: 400 });
  }

  // The key is read HERE and nowhere a response can reach. Scoped to the
  // session editor and to a PENDING row, so this cannot be turned into "read
  // any tax form's key by id".
  const pending = await prisma.editorTaxForm.findFirst({
    where: {
      id: uploadId,
      userId: userId!,
      status: EDITOR_TAX_FORM_PENDING_STATUS,
    },
    select: { formStoragePath: true },
  });
  if (!pending) {
    return NextResponse.json(
      {
        error: "That upload has expired or was already used. Start again.",
        refusal: "NOT_PENDING",
      },
      { status: 404 },
    );
  }

  const observed = await headObject(pending.formStoragePath);
  const result = await confirmEditorTaxFormUpload(userId!, uploadId, {
    contentType: observed?.contentType ?? null,
    sizeBytes: observed?.contentLength ?? null,
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, refusal: result.refusal },
      { status: result.refusal === "NOT_PENDING" ? 404 : 400 },
    );
  }

  return NextResponse.json(
    { filed: true, ...(await statusBody(userId!)) },
    { status: 201 },
  );
}

export const GET = routeHandler("editor/tax-form GET", getHandler);
export const PUT = routeHandler("editor/tax-form PUT", putHandler);
export const POST = routeHandler("editor/tax-form POST", postHandler);
