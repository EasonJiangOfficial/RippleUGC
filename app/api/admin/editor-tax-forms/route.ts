/**
 * ADMIN-ONLY: THE EDITOR TAX-CERTIFICATE FILE.
 *
 * Owner, 2026-08-09, verbatim: *"can I just send them a form through ripple and
 * they have to fill it out and reupload it into ripple and we're good"*. This is
 * the "and we're good" half — the place the owner can see that every editor he
 * is about to pay has a signed W-8BEN (or W-9) on file, and can open one when
 * he needs to.
 *
 *   GET  — per editor: is a form on file, which one, and when. PRESENCE ONLY.
 *   POST — retrieve ONE editor's document as a SHORT-LIVED signed URL, and LOG
 *          who did it.
 *
 * ═══ ⛔ WHY RETRIEVAL IS A POST, AND NOT A FIELD ON THE LIST ═══════════════
 * A signed W-8BEN carries full legal name, residential address, date of birth
 * and often a foreign TIN. It is the most sensitive artefact in this product —
 * strictly more so than the PayPal address, which is already encrypted at rest.
 *
 *   · A LIST IS THE SURFACE THAT LEAKS. It is screenshotted, cached by the
 *     browser, pasted into support threads, and rendered for every row whether
 *     or not anybody needed it. So the list carries presence and nothing else;
 *     `listEditorTaxFormSummaries` does not even SELECT the storage key.
 *   · EVERY READ IS RECORDED. "Who looked at whose tax document?" has to be
 *     answerable, and a GET that mints a URL per row would make the answer
 *     "everyone, constantly". One POST = one subject = one `EditorTaxFormAccess`
 *     row naming the admin who asked.
 *   · A POST IS ALSO BLOCKED UNDER "VIEW AS". Middleware 403s every non-GET
 *     /api/* under an impersonation cookie, so an impersonated session cannot
 *     reach a tax document even if it somehow reached this route.
 *
 * ═══ ⚠️ THE SIGNED URL IS SHORT-LIVED, AND THAT IS NOT ENOUGH ══════════════
 * 120 seconds — long enough to click, too short to sit in a chat log usefully.
 * But `lib/storage-url.ts` records that the media bucket still carries an
 * UNCONDITIONAL public-read grant to `Principal: "*"` (verified 2026-07-25;
 * lockdown PLANNED, NOT DONE), so the underlying object is reachable by anyone
 * who learns its KEY, signature or no signature. THE EXISTING STORAGE PATH IS
 * PUBLICLY ADDRESSABLE AND THAT IS WRONG FOR THIS FILE. What this route can do
 * — never disclose the key, never list it, never log it, mint short signatures,
 * record every retrieval — it does. The FIX is infrastructure and is an OWNER
 * action in the unit report: finish the bucket lockdown, or move this prefix to
 * its own never-public bucket.
 *
 * ⛔ NO MONEY MOVES HERE. No payout rail is imported, `sendEditorPayout` gains
 * no caller, and nothing on this route settles, cancels or pays anything.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { routeHandler } from "@/lib/api/json-boundary";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import {
  listEditorTaxFormAccesses,
  listEditorTaxFormSummaries,
  recordEditorTaxFormAccess,
  revealEditorTaxFormForAdmin,
} from "@/lib/editor/tax-form";
import { TAX_FORM_DOWNLOAD_EXPIRY_SECONDS } from "@/lib/editor/tax-form-catalog";

/**
 * One row of the overview. ⚠️ NO KEY, NO URL, NO FILENAME — see the header.
 * `usPerson` is here because it is a yes/no self-declaration, not PII, and the
 * owner needs to see WHICH form he should be expecting.
 */
export interface AdminEditorTaxFormDto {
  editorUserId: string;
  editor: { name: string | null; email: string };
  usPerson: boolean | null;
  onFile: boolean;
  formType: string | null;
  label: string | null;
  uploadedAt: string | null;
}

async function getHandler() {
  const { error } = await requireAdmin("page:editors");
  if (error) return error;

  const rows = await listEditorTaxFormSummaries();
  return NextResponse.json({
    editors: rows.map(
      (r): AdminEditorTaxFormDto => ({
        editorUserId: r.editorUserId,
        editor: r.editor,
        usPerson: r.usPerson,
        onFile: r.onFile,
        formType: r.formType,
        label: r.label,
        uploadedAt: r.uploadedAt?.toISOString() ?? null,
      }),
    ),
  });
}

const retrieveSchema = z.object({
  editorUserId: z.string().min(1).max(255),
  /**
   * Optional: a SPECIFIC (possibly superseded) certificate. Present so the
   * owner can open the form that was on file when a given payment was made —
   * `EditorWithdrawalRequest.taxFormId` names it — rather than only whatever is
   * current.
   */
  formId: z.string().min(1).max(255).optional(),
});

async function postHandler(req: Request) {
  const { userId, error } = await requireAdmin("page:editors");
  if (error) return error;

  const parsed = retrieveSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "editorUserId is required" }, { status: 400 });
  }

  const found = await revealEditorTaxFormForAdmin(
    parsed.data.editorUserId,
    parsed.data.formId ?? null,
  );
  if (!found.ok) {
    return NextResponse.json(
      { error: found.error, refusal: found.refusal },
      { status: 404 },
    );
  }

  // ⚠️ LOG BEFORE HANDING OVER THE URL. If the write fails the retrieval still
  // proceeds (the admin is entitled to it and a logging outage must not block
  // the owner's own compliance file) — but `logged: false` comes back in the
  // body so the failure is VISIBLE rather than silently unrecorded.
  const actor = await prisma.user
    .findUnique({ where: { id: userId! }, select: { email: true } })
    .catch(() => null);
  const { logged } = await recordEditorTaxFormAccess({
    taxFormId: found.formId,
    editorUserId: parsed.data.editorUserId,
    viewedByUserId: userId!,
    // Snapshotted so deleting the admin cannot erase who read the document.
    viewedByEmail: actor?.email ?? "(unknown)",
  });

  const downloadUrl = await createSignedDownloadUrl(
    // ⚠️ The key goes INTO the signer and nowhere else. It is not in the
    // response body, not in a log line, and not in the access row.
    found.storagePath,
    TAX_FORM_DOWNLOAD_EXPIRY_SECONDS,
  );

  return NextResponse.json({
    formId: found.formId,
    formType: found.formType,
    label: found.label,
    contentType: found.contentType,
    downloadUrl,
    expiresInSeconds: TAX_FORM_DOWNLOAD_EXPIRY_SECONDS,
    logged,
    // The counterweight, shown back to the person who just triggered one: every
    // read of this editor's documents, including the one they just made.
    accesses: (await listEditorTaxFormAccesses(parsed.data.editorUserId)).map(
      (a) => ({
        id: a.id,
        viewedByEmail: a.viewedByEmail,
        viewedAt: a.viewedAt.toISOString(),
      }),
    ),
  });
}

export const GET = routeHandler("admin/editor-tax-forms GET", getHandler);
export const POST = routeHandler("admin/editor-tax-forms POST", postHandler);
