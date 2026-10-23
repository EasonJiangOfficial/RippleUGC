/**
 * POST /api/community/courses/lessons/[id]/multipart/complete
 *
 * Final step of a large lesson attachment upload: tell S3 to assemble the
 * uploaded parts into the object at `path`.
 *
 * This route does NOT write `videoPath`/`pdfPath` onto the lesson. The client
 * still PATCHes `.../lessons/[id]` afterwards, exactly as the single-PUT flow
 * has always done — so the multipart path slots in without changing how a
 * lesson's content slots are persisted, and without touching the carefully
 * ordered destructive-delete logic on that PATCH route.
 *
 * OWNERSHIP: `path` is validated against this lesson's own prefix, rebuilt from
 * the server's `orgId` and the lesson the caller was just authorised for. The
 * video routes get the same property by reading `storagePath` off a `Video`
 * row; a lesson upload has no row, so `isLessonUploadPath` is the equivalent
 * guard. See its docblock for why the two are equally strong.
 *
 * ETAGS ARE RESOLVED SERVER-SIDE. The client MAY send the ETags it read off its
 * part responses, but they are a hint, not a requirement: a cross-origin XHR
 * can only read the `ETag` response header if the bucket's CORS config lists it
 * in `ExposeHeaders`, and when it does not, the browser hands back `null` with
 * no error at all. Trusting the client alone would make this route's
 * correctness depend on a bucket setting nobody can verify from here. So
 * whenever the supplied list is missing, short, or has a null/blank entry, we
 * call `ListParts` and use S3's own answer.
 *
 * On ANY failure the multipart upload is aborted before the error propagates —
 * abandoned parts bill indefinitely.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgLeader } from "@/lib/community/auth";
import { refusePlatformStaffWrite } from "@/lib/org/staff-write-guard";
import { findOwnedLesson } from "@/lib/community/courses";
import {
  abortMultipartUpload,
  completeMultipartUpload,
  listMultipartParts,
  type CompletedPart,
} from "@/lib/storage";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { isLessonUploadPath } from "@/lib/community/lesson-upload-limits";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { navFeatureKeyForCourseKind } from "@/lib/community/course-kind";

const schema = z.object({
  path: z.string().min(1),
  uploadId: z.string().min(1),
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().positive(),
        etag: z.string().nullable().optional(),
      }),
    )
    .optional(),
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

  const parsed = schema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const { path, uploadId, parts: clientParts } = parsed.data;

  if (!isLessonUploadPath(path, orgId!, id)) {
    return NextResponse.json({ error: "Invalid upload path" }, { status: 403 });
  }

  try {
    // Use the client's ETags only when the list is complete and every entry is
    // a non-blank string; otherwise ask S3 (see the docblock on CORS).
    const usable: CompletedPart[] | null =
      clientParts && clientParts.length > 0
        ? clientParts.every((p) => typeof p.etag === "string" && p.etag.trim().length > 0)
          ? clientParts.map((p) => ({ partNumber: p.partNumber, etag: p.etag as string }))
          : null
        : null;

    const resolved = usable ?? (await listMultipartParts(path, uploadId));
    if (resolved.length === 0) {
      return NextResponse.json(
        { error: "No uploaded parts found for this upload" },
        { status: 409 },
      );
    }

    // `completeMultipartUpload` re-sorts by part number — the browser uploads
    // parts concurrently, so its completion order is not part order and S3
    // rejects an out-of-order list with InvalidPartOrder.
    await completeMultipartUpload(path, uploadId, resolved);
  } catch (err) {
    // Mandatory: an upload that failed to assemble still holds billable parts.
    // Wrapped so a failing abort cannot mask the real error.
    try {
      await abortMultipartUpload(path, uploadId);
    } catch {
      /* best-effort; the bucket lifecycle rule is the backstop */
    }
    throw err;
  }

  return NextResponse.json({ path, videoPath: path });
}

/**
 * S3's `CompleteMultipartUpload` is NOT instant on a large upload. It assembles
 * every part server-side, and when the browser could not read part ETags (a
 * cross-origin XHR cannot unless the bucket CORS exposes them) this route also
 * calls `listMultipartParts`, which PAGINATES at 1,000 parts per request.
 *
 * A 5 GB upload is hundreds of parts. On Vercel's short default budget that is
 * a 504 AFTER every byte has already been paid for and uploaded — the worst
 * possible place to time out, because the user has done all the waiting and
 * gets nothing. Owner hit exactly this: a 2 GB upload sat at 100% forever.
 *
 * 300s matches the other long-running routes in this app
 * (`brand/refresh`, `community/refresh`).
 */
export const maxDuration = 300;

export const POST = routeHandler(
  "community/courses/lessons/[id]/multipart/complete POST",
  postHandler,
);
