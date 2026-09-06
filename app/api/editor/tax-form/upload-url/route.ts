/**
 * POST /api/editor/tax-form/upload-url — a presigned PUT for the SIGNED tax
 * certificate.
 *
 * Owner, 2026-08-09, verbatim: *"can I just send them a form through ripple and
 * they have to fill it out and reupload it into ripple and we're good"*. This is
 * the "reupload it into ripple" half.
 *
 * ═══ IT REUSES THE EXISTING UPLOAD PATH, ON PURPOSE ════════════════════════
 * Presign → browser PUTs to S3 → confirm, exactly as edit deliveries and
 * portfolio assets already do (`createSignedUploadUrl`, with the declared length
 * and type BOUND INTO THE SIGNATURE). No second storage mechanism is
 * introduced. What IS different is everything about how the resulting key and
 * object are treated — see below.
 *
 * ═══ ⛔ THE KEY IS NEVER RETURNED, AND NEVER ACCEPTED ══════════════════════
 * The delivery presign hands the client back a `storagePath` and takes it again
 * at confirm time. THIS ROUTE DOES NOT. It returns an opaque `uploadId` (the
 * `EditorTaxForm` row id) and the signed URL, and the confirm step takes the
 * `uploadId` — so the key never leaves the server in either direction.
 *
 * That is not belt-and-braces, and the reason is dated — see the corrected
 * measurement in `lib/editor/tax-form-catalog.ts`. Short version: the media
 * bucket DID carry an unconditional public-read grant to `Principal: "*"`
 * (2026-07-25), and it no longer does — an unauthenticated GET on a real key
 * returns 403 (verified live 2026-08-10). But all four PublicAccessBlock
 * settings are still off, so one policy edit re-opens every object the presign
 * path has ever written. For a marketing clip that risk is a shrug; for a
 * signed W-8BEN carrying a legal name, a home address, a date of birth and a
 * foreign TIN it is the worst disclosure in this product, so this route is
 * built for the day the grant comes back. The mitigations here are
 * unguessability and non-disclosure; the FIX is infrastructure (turn the block
 * settings on, or give this prefix its own never-public bucket) and it is an
 * OWNER action in the unit report.
 *
 * ═══ ⛔ THE CLIENT'S FILENAME IS DISCARDED ═════════════════════════════════
 * `juan-dela-cruz-w8ben-signed.pdf` names the person in the key itself, and the
 * key is the secret. The route never reads a filename: the key is
 * `editor-tax-forms/{cuid}{cuid}/form.<ext>`, where the extension comes from the
 * ALLOWED content type and nothing else.
 *
 * ⛔ NO MONEY MOVES HERE and no payout rail is imported.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { createSignedUploadUrl } from "@/lib/storage";
import { requireEditor } from "@/lib/editor/auth";
import { beginEditorTaxFormUpload } from "@/lib/editor/tax-form";
import {
  MAX_TAX_FORM_BYTES,
  editorTaxFormStoragePath,
  isAllowedTaxFormContentType,
  normaliseTaxFormContentType,
} from "@/lib/editor/tax-form-catalog";

/**
 * ⚠️ NO `filename` FIELD, AND THAT IS THE POINT. See the header: a filename is
 * the one client input that would put the editor's own name into the secret.
 */
const bodySchema = z.object({
  formType: z.string().trim().min(1).max(16),
  contentType: z.string().trim().min(1).max(127),
  sizeBytes: z.number().int().positive(),
});

async function postHandler(req: NextRequest) {
  // Same onboarding step as ../route.ts — the presign for the certificate the
  // onboarding card uploads. Without the flag the card's Upload button 403s for
  // exactly the editor who has to use it. Still per-editor rate-limited below,
  // and `userId` comes from the session.
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  // Modest per-editor cap. Every call mints a fresh key and a PENDING row, and
  // an abandoned one leaves bytes in the bucket that nothing later references.
  const rl = await checkRateLimit(`editor-tax-form-presign:${userId}`, {
    maxRequests: 10,
    windowSec: 3600,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many upload attempts. Try again in a little while." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const parsed = bodySchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const contentType = normaliseTaxFormContentType(parsed.data.contentType);
  if (!isAllowedTaxFormContentType(contentType)) {
    return NextResponse.json(
      {
        error:
          "Send the signed form as a PDF, or a clear photo of it (JPEG, PNG " +
          "or HEIC).",
      },
      { status: 415 },
    );
  }
  if (parsed.data.sizeBytes > MAX_TAX_FORM_BYTES) {
    return NextResponse.json(
      {
        error: `That file is too large. The limit is ${Math.floor(
          MAX_TAX_FORM_BYTES / (1024 * 1024),
        )} MB.`,
      },
      { status: 413 },
    );
  }

  // ⚠️ TWO INDEPENDENT cuid2 TOKENS, AND NOTHING DERIVABLE. Not the userId —
  // `editorUserId` is already published in the admin withdrawal DTO, so a key
  // containing it would be partially reconstructable from a response a browser
  // has held. Not a timestamp, not an email, not a filename.
  const storagePath = editorTaxFormStoragePath(
    `${createId()}${createId()}`,
    contentType,
  );

  const begun = await beginEditorTaxFormUpload(
    // ⚠️ The SESSION user id. Never a body field — storing somebody else's
    // certificate under your account (or yours under theirs) is a disclosure
    // and a gate bypass in one.
    userId!,
    {
      formType: parsed.data.formType,
      contentType,
      sizeBytes: parsed.data.sizeBytes,
      storagePath,
    },
  );
  if (!begun.ok) {
    return NextResponse.json(
      { error: begun.error, refusal: begun.refusal },
      { status: 400 },
    );
  }

  const uploadUrl = await createSignedUploadUrl(
    begun.storagePath,
    begun.contentType,
    // BOUND INTO THE SIGNATURE, so a URL minted for a 3 MB PDF cannot be used
    // to push 2 GB into the bucket.
    begun.sizeBytes,
  );

  // ⚠️ `storagePath` IS DELIBERATELY ABSENT FROM THIS BODY. The signed URL
  // necessarily contains the key — that is what a presigned PUT is, and it is
  // the same exposure every other uploader in this repo has — but nothing
  // durable, listable or loggable carries it, and the confirm step needs only
  // the opaque `uploadId`.
  return NextResponse.json({
    uploadId: begun.uploadId,
    uploadUrl,
    formType: begun.formType,
    contentType: begun.contentType,
    contentLength: begun.sizeBytes,
  });
}

export const POST = routeHandler(
  "editor/tax-form/upload-url POST",
  postHandler,
);
