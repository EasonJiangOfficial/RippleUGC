/**
 * POST /api/community/courses/lessons/[id]/multipart/create
 *
 * Step 1 of the LARGE lesson-attachment upload flow, and the counterpart of
 * `POST .../lessons/[id]/upload-url` (which stays the path for small files).
 *
 * WHY THIS EXISTS: a single presigned PUT is capped by S3 at 5 GB, so no amount
 * of raising `MAX_LESSON_VIDEO_BYTES` alone could ever deliver "upload however
 * big". Worse, a multi-GB single PUT sends everything on one TCP stream — which
 * is limited by the bandwidth-delay product rather than the user's line speed —
 * with no progress, no cancel, and total loss on one dropped connection. This
 * route starts an S3 multipart upload so the browser can send parts
 * concurrently, resume a failed part without restarting, and cancel for real.
 *
 * WHY IT IS A SIBLING OF `/api/videos/multipart/create` RATHER THAN A SHARED
 * ROUTE. The two differ at every step that matters, and only agree on the S3
 * calls in between:
 *
 *  - AUTH. Videos use `requireSession` and a per-user key prefix. Lessons use
 *    `requireOrgLeader` + `findOwnedLesson`, an org-scoped check.
 *  - THE ROW. A video upload pre-creates a `prisma.video` row so the client has
 *    an id to attach. A lesson attachment is NOT a Video and creates no row at
 *    all — nothing is persisted until the finished path is PATCHed onto the
 *    lesson (see the abort route for why that is actually the safer shape).
 *  - THE QUOTA. `/api/videos/multipart/create` charges `canUploadVideo` /
 *    `incrementUploadCount`, the per-plan DAILY video gate. A leader uploading
 *    course material must NOT burn a creator's daily video quota, so that gate
 *    is deliberately absent here. Folding these two routes into one would put
 *    that quota exactly one boolean away from the lesson path.
 *
 * What IS shared is everything worth sharing: the part planner
 * (`lib/upload/part-plan` — the same function the browser slices with), the S3
 * primitives in `lib/storage`, the caps in `lib/community/lesson-upload-limits`,
 * and the client uploader in `lib/upload/multipart-upload`.
 *
 * TASK #131 IS PRESERVED: every part URL binds that part's EXACT byte length
 * into its signature (`createSignedPartUploadUrl`), and part lengths derive
 * from the `sizeBytes` this route cap-checks. Without that, handing out N part
 * URLs would be a wide-open bypass of the size cap.
 *
 * COST: the parts of an incomplete multipart upload are billed until the upload
 * is completed or aborted, so the client MUST call ../abort on cancel and on
 * unrecoverable error.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "crypto";
import { requireOrgLeader } from "@/lib/community/auth";
import { refusePlatformStaffWrite } from "@/lib/org/staff-write-guard";
import { findOwnedLesson } from "@/lib/community/courses";
import {
  abortMultipartUpload,
  createMultipartUpload,
  createSignedPartUploadUrl,
} from "@/lib/storage";
import { checkRateLimit } from "@/lib/rate-limit";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import {
  lessonSizeExceededMessage,
  lessonUploadKey,
  lessonUploadLimit,
} from "@/lib/community/lesson-upload-limits";
import { SIGN_BATCH_PARTS, choosePartSize, planParts } from "@/lib/upload/part-plan";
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
  // REQUIRED here, unlike the single-PUT route where it stayed optional for
  // backward compatibility. A multipart plan cannot be built without it, and
  // it is what the per-part signatures bind the cap to.
  sizeBytes: z.number().int().positive(),
});

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, orgId, error, teamRole } = await requireOrgLeader({ allowStaff: true });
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

  // Each create allocates an S3 uploadId whose parts bill until completed or
  // aborted, so an unbounded loop here is a real cost vector even for an
  // authenticated leader. Generous enough never to bother a human replacing a
  // handful of lesson videos.
  const rl = await checkRateLimit(`lesson-multipart:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many upload requests. Please slow down." },
      { status: 429 },
    );
  }

  const parsed = schema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const { contentType, sizeBytes } = parsed.data;
  const { maxBytes, isPdf } = lessonUploadLimit(contentType);
  if (sizeBytes > maxBytes) {
    return NextResponse.json(
      { error: lessonSizeExceededMessage(contentType) },
      { status: 413 },
    );
  }

  const ext = parsed.data.ext ?? (isPdf ? "pdf" : contentType.split("/")[1] ?? "mp4");
  // Namespaced by org + lesson with a fresh uuid per upload, so re-uploads never
  // collide. This prefix is ALSO the ownership boundary the sign/complete/abort
  // routes re-check — see `isLessonUploadPath`.
  const path = lessonUploadKey(orgId!, id, randomUUID(), ext);

  const uploadId = await createMultipartUpload(path, contentType);

  // The plan comes from the SHARED planner, and only `partSize` goes back to the
  // browser — which re-derives the identical ranges from it. A one-byte
  // disagreement would fail every part with SignatureDoesNotMatch.
  const partSize = choosePartSize(sizeBytes);
  const plan = planParts(sizeBytes, partSize);

  // ONLY THE FIRST BATCH IS SIGNED. Two reasons, and the second is the one that
  // actually bites: a 5 GB upload plans 320 parts, so signing all of them would
  // return hundreds of KB of JSON — and presigned part URLs expire in an hour,
  // so the tail of that list would be DEAD before the uploader reached it on any
  // ordinary connection. The
  // browser calls ../sign for each subsequent batch as it advances, minting
  // each URL minutes before it is used however long the transfer runs.
  let parts;
  try {
    parts = await Promise.all(
      plan.slice(0, SIGN_BATCH_PARTS).map(async (p) => ({
        partNumber: p.partNumber,
        url: await createSignedPartUploadUrl(path, uploadId, p.partNumber, p.length),
      })),
    );
  } catch (err) {
    // Never leave a started multipart upload behind on a failure to hand out
    // its URLs — those parts would bill forever. Best-effort and wrapped so a
    // failing abort cannot mask the original error.
    try {
      await abortMultipartUpload(path, uploadId);
    } catch {
      /* best-effort; the bucket lifecycle rule is the backstop */
    }
    throw err;
  }

  return NextResponse.json({
    path,
    // `videoPath` kept alongside `path` for symmetry with the single-PUT route.
    videoPath: path,
    uploadId,
    partSize,
    totalParts: plan.length,
    parts,
  });
}

export const POST = routeHandler(
  "community/courses/lessons/[id]/multipart/create POST",
  postHandler,
);
