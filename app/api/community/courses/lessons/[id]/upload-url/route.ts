/**
 * Signed upload URL for a SMALL lesson attachment (leader only).
 *  - POST /api/community/courses/lessons/[id]/upload-url   body: { contentType, ext? }
 *    → { uploadUrl, videoPath }
 *
 * The browser PUTs the file straight to S3 (private bucket), then PATCHes
 * `videoPath` (+ durationSec) onto the lesson. Ownership-checked. (Storage is
 * S3 — `lib/storage.ts` builds an `S3Client`. This docblock used to say
 * "Supabase Storage", which has not been true for a long time.)
 *
 * THIS IS THE SMALL-FILE PATH. Anything above `MULTIPART_THRESHOLD_BYTES` goes
 * through `.../multipart/create` instead: a single presigned PUT is capped by
 * S3 at 5 GB and sends everything on one un-cancellable, un-instrumented TCP
 * stream. The size caps are shared between both paths
 * (`lib/community/lesson-upload-limits`) so they cannot drift.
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
import { refusePlatformStaffWrite } from "@/lib/org/staff-write-guard";
import { findOwnedLesson } from "@/lib/community/courses";
import { createSignedUploadUrl } from "@/lib/storage";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  lessonSizeExceededMessage,
  lessonUploadKey,
  lessonUploadLimit,
} from "@/lib/community/lesson-upload-limits";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { navFeatureKeyForCourseKind } from "@/lib/community/course-kind";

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
  const { orgId, userId, error, teamRole } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  // The RIPPLE PLATFORM pool seat writes NOTHING. A real employing org's
  // staff may still add content (owner, 2026-08-19). See
  // lib/org/staff-write-guard.ts.
  const platformStaffDenied = refusePlatformStaffWrite(teamRole);
  if (platformStaffDenied) return platformStaffDenied;
  const { id } = await params;

  const owned = await findOwnedLesson(orgId!, id);
  if (!owned) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  // The nav key FOLLOWS THE ROW'S KIND, and so this guard has to run AFTER
  // the ownership lookup that tells us the kind. Recorded calls is a Course
  // twin with its own nav row and its own toggle: hard-coding "course" here
  // both left Recorded calls open when it was switched off, and locked
  // Recorded calls out when Course was switched off.
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, navFeatureKeyForCourseKind(owned.module.course.kind));
  if (disabled) return disabled;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const { maxBytes, isPdf } = lessonUploadLimit(parsed.data.contentType);
  if (parsed.data.sizeBytes !== undefined && parsed.data.sizeBytes > maxBytes) {
    return NextResponse.json(
      { error: lessonSizeExceededMessage(parsed.data.contentType) },
      { status: 413 },
    );
  }
  const ext = parsed.data.ext ?? (isPdf ? "pdf" : parsed.data.contentType.split("/")[1] ?? "mp4");
  // Namespaced by community + lesson; a fresh uuid per upload so re-uploads
  // never collide and the old object can be cleaned up on PATCH. Built from the
  // SAME helper the multipart routes mint and validate keys with.
  const path = lessonUploadKey(orgId!, id, randomUUID(), ext);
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

export const POST = routeHandler(
  "community/courses/lessons/[id]/upload-url POST",
  postHandler,
);
