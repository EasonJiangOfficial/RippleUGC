/**
 * POST /api/community/courses/lessons/[id]/multipart/sign
 *
 * Mint the NEXT batch of presigned part URLs for an in-progress lesson upload.
 *
 * THIS ROUTE IS THE ANSWER TO PRESIGNED-URL EXPIRY, which is the part of a
 * very-large-file uploader most likely to be got wrong. Presigned part URLs
 * expire (1 hour — `createSignedPartUploadUrl`), and a multi-gigabyte upload on
 * a normal connection runs far longer than any expiry anyone should be willing
 * to grant. So signing every part at create time is wrong twice over:
 *
 *  1. A several-hundred-part plan is hundreds of KB of JSON, most of which is
 *     never used.
 *  2. The tail of that list EXPIRES MID-TRANSFER. The upload would die
 *     partway through with a 403 that looks like an auth bug.
 *
 * Batching sideways past both: the uploader asks for `SIGN_BATCH_PARTS` URLs at
 * a time as it advances, so every URL is minted minutes before it is used no
 * matter how long the whole transfer takes. The uploader also drops a part's
 * URL after a failed attempt and comes back here, which is what recovers a URL
 * that did age out.
 *
 * AUTHORISATION IS RE-CHECKED IN FULL, exactly as at create — leader session,
 * lesson ownership, and the key prefix. A signing endpoint that trusted the
 * caller because "they must have called create" would be a way to mint writes
 * into any key. `isLessonUploadPath` is what stands in for the `Video` row
 * lookup the video routes use; see its docblock.
 *
 * TASK #131 IS PRESERVED HERE TOO, and this is the endpoint where it matters
 * most: each URL binds its part's EXACT byte length, and those lengths come
 * from a plan re-derived from a `sizeBytes` that is cap-checked on every single
 * call. So the total number of bytes all outstanding URLs can write is exactly
 * `sizeBytes`, and `sizeBytes` can never exceed the cap. Drop either the
 * per-part length binding or the re-check here and this route becomes an
 * unbounded write primitive.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgLeader } from "@/lib/community/auth";
import { refusePlatformStaffWrite } from "@/lib/org/staff-write-guard";
import { findOwnedLesson } from "@/lib/community/courses";
import { createSignedPartUploadUrl } from "@/lib/storage";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import {
  isLessonUploadPath,
  lessonUploadLimitForPath,
  lessonSizeExceededMessageForPath,
} from "@/lib/community/lesson-upload-limits";
import { SIGN_BATCH_PARTS, choosePartSize, planParts } from "@/lib/upload/part-plan";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { navFeatureKeyForCourseKind } from "@/lib/community/course-kind";

const schema = z.object({
  path: z.string().min(1),
  uploadId: z.string().min(1),
  contentType: z
    .string()
    .max(100)
    .regex(/^(video\/|application\/pdf$)/, "Only video/* or application/pdf uploads are allowed"),
  sizeBytes: z.number().int().positive(),
  fromPartNumber: z.number().int().positive(),
  count: z.number().int().positive().max(SIGN_BATCH_PARTS),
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

  // `contentType` is deliberately NOT destructured. The schema still validates
  // it (rejecting anything that is not video/* or application/pdf), but no
  // decision may be derived from it here — see the cap check below.
  const { path, uploadId, sizeBytes, fromPartNumber, count } = parsed.data;

  // The key must sit inside THIS lesson's own prefix, rebuilt from the server's
  // orgId and the lesson we just authorised. Never trust the path as sent.
  if (!isLessonUploadPath(path, orgId!, id)) {
    return NextResponse.json({ error: "Invalid upload path" }, { status: 403 });
  }

  // Re-checked on EVERY call, not just at create — see the docblock.
  //
  // The cap comes from the PATH, never from `contentType`. `path` was minted
  // server-side at create and re-validated by `isLessonUploadPath` two lines
  // up, so its extension is an unforgeable record of what this upload is.
  // `contentType` is just a claim in this request body, and re-deriving the
  // cap from it let a caller create as `application/pdf` (25 MB cap, `.pdf`
  // key) and then sign as `video/mp4` at 5 GB — a 200x bypass of the PDF cap
  // with the bytes landing on the `.pdf` key. Do not reintroduce it.
  if (sizeBytes > lessonUploadLimitForPath(path).maxBytes) {
    return NextResponse.json(
      { error: lessonSizeExceededMessageForPath(path) },
      { status: 413 },
    );
  }

  // Re-derived from the SAME shared planner and the SAME declared size, so the
  // lengths signed here are byte-identical to the ones create signed and to the
  // slices the browser sends.
  const plan = planParts(sizeBytes, choosePartSize(sizeBytes));
  if (fromPartNumber > plan.length) {
    return NextResponse.json(
      { error: `Part ${fromPartNumber} is beyond this upload's ${plan.length} parts` },
      { status: 400 },
    );
  }

  // `plan` is 1-based by part number and dense, so the slice is a direct index.
  const batch = plan.slice(fromPartNumber - 1, fromPartNumber - 1 + count);
  const parts = await Promise.all(
    batch.map(async (p) => ({
      partNumber: p.partNumber,
      url: await createSignedPartUploadUrl(path, uploadId, p.partNumber, p.length),
    })),
  );

  return NextResponse.json({ parts });
}

export const POST = routeHandler(
  "community/courses/lessons/[id]/multipart/sign POST",
  postHandler,
);
