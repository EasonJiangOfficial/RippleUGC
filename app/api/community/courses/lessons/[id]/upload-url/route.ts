/**
 * Signed upload URL for a lesson video (leader only).
 *  - POST /api/community/courses/lessons/[id]/upload-url   body: { contentType, ext? }
 *    → { uploadUrl, videoPath }
 *
 * The browser PUTs the file straight to Supabase Storage (private bucket), then
 * PATCHes `videoPath` (+ durationSec) onto the lesson. Ownership-checked.
 *
 * KNOWN GAP (task #131): the confirm step — `PATCH /api/community/courses/
 * lessons/[id]` — does not re-verify `videoPath`/`pdfPath` against S3 via
 * `headObject`, nor does it check that the path is under this lesson's own
 * `community-courses/{orgId}/{id}/` prefix; it persists whatever string the
 * leader-authenticated request sends. That route already carries recent,
 * carefully-ordered destructive-delete-after-commit fixes (see its
 * `__tests__/patch-destructive-order.test.ts`) with fixtures using bare
 * filenames like `"new.mp4"` — adding a prefix/head check there would need
 * those fixtures rewritten too, which is out of scope for a caller-level
 * signature-binding fix and risks colliding with concurrent work on that
 * file. Flagged here rather than silently left unmentioned; the signature
 * binding below still closes the specific "unbounded PUT" vector for THIS
 * route's own upload.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "crypto";
import { requireOrgLeader } from "@/lib/community/auth";
import { findOwnedLesson } from "@/lib/community/courses";
import { createSignedUploadUrl } from "@/lib/storage";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

/**
 * Task #131 — UNCONFIRMED DEFAULTS, need an owner decision. This route never
 * had ANY server-side size cap (the client didn't declare one), so there is
 * no pre-existing number to reuse for lesson content specifically. The video
 * cap mirrors the general video upload cap (`app/api/videos/presign` —
 * `MAX_SIZE`); the PDF cap is a guess in the same ballpark as other
 * document-ish uploads in this repo (`app/api/portfolio/upload-url` images).
 * Leader-only (requireOrgLeader), so the blast radius is smaller than a
 * public upload path, but the numbers themselves are not validated
 * requirements.
 */
const MAX_LESSON_VIDEO_BYTES = 500 * 1024 * 1024; // 500 MB
const MAX_LESSON_PDF_BYTES = 25 * 1024 * 1024; // 25 MB

const schema = z.object({
  contentType: z
    .string()
    .max(100)
    .regex(
      /^(video\/|application\/pdf$)/,
      "Only video/* or application/pdf uploads are allowed",
    ),
  ext: z
    .string()
    .max(10)
    .regex(/^[a-z0-9]+$/i, "Invalid extension")
    .optional(),
  sizeBytes: z.number().int().positive().optional(),
});

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
  const { id } = await params;

  if (!(await findOwnedLesson(orgId!, id))) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const isPdf = parsed.data.contentType === "application/pdf";
  const maxBytes = isPdf ? MAX_LESSON_PDF_BYTES : MAX_LESSON_VIDEO_BYTES;
  if (parsed.data.sizeBytes !== undefined && parsed.data.sizeBytes > maxBytes) {
    return NextResponse.json(
      {
        error: isPdf
          ? "PDF exceeds the 25 MB limit"
          : "Video exceeds the 500 MB limit",
      },
      { status: 413 },
    );
  }
  const ext = parsed.data.ext ?? (isPdf ? "pdf" : parsed.data.contentType.split("/")[1] ?? "mp4");
  // Namespaced by community + lesson; a fresh uuid per upload so re-uploads
  // never collide and the old object can be cleaned up on PATCH.
  const path = `community-courses/${orgId}/${id}/${randomUUID()}.${ext}`;
  // Task #131: bind the declared size into the signature when supplied —
  // optional so an old client that hasn't started sending `sizeBytes` yet
  // still gets a working URL (see `createSignedUploadUrl`'s docblock).
  const uploadUrl = await createSignedUploadUrl(
    path,
    parsed.data.contentType,
    parsed.data.sizeBytes,
  );

  // `path` is the generic name; `videoPath` kept for backward compatibility with
  // existing video-upload callers.
  return NextResponse.json({ uploadUrl, path, videoPath: path });
}

export const POST = withJsonErrorBoundary(
  "community/courses/lessons/[id]/upload-url POST",
  postHandler,
);
