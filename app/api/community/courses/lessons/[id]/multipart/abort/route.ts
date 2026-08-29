/**
 * POST /api/community/courses/lessons/[id]/multipart/abort
 *
 * Discard an in-progress lesson upload — called when the leader hits the X
 * mid-upload, and on any unrecoverable client-side error.
 *
 * THIS IS NOT OPTIONAL HOUSEKEEPING. The parts already pushed to an incomplete
 * multipart upload are stored and BILLED by S3 indefinitely. They do not appear
 * in an object listing, so the charge accrues silently and is genuinely hard to
 * notice — and at the lesson cap a single abandoned upload can be far larger
 * than anything the video path could leak.
 *
 * OWNERSHIP: `path` is validated against this lesson's own prefix, rebuilt from
 * the server's `orgId` and the lesson the caller was just authorised for.
 *
 * NO DB ROW IS RELEASED HERE, and that is a real difference from
 * `/api/videos/multipart/abort` rather than an omission. That route must delete
 * the `Video` row it pre-created, and has to prove storage is clear FIRST —
 * because that row carries `storagePath`, the only record anywhere that a given
 * S3 key belongs to that upload, so deleting it while the object survives turns
 * a tracked orphan into an invisible one. A lesson upload persists NOTHING
 * until the finished path is PATCHed onto the lesson, so there is no pointer to
 * lose and no irreversible delete to gate. The verification below is therefore
 * kept for what it still buys — an honest `storageCleared` for the caller and a
 * loud log naming the exact key when S3 did not clear — rather than as a guard
 * on a destructive write.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgLeader } from "@/lib/community/auth";
import { refusePlatformStaffWrite } from "@/lib/org/staff-write-guard";
import { findOwnedLesson } from "@/lib/community/courses";
import {
  abortMultipartUpload,
  deleteStorageObject,
  isNoSuchUploadError,
  listMultipartParts,
  objectExists,
} from "@/lib/storage";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { isLessonUploadPath } from "@/lib/community/lesson-upload-limits";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { navFeatureKeyForCourseKind } from "@/lib/community/course-kind";

const schema = z.object({
  path: z.string().min(1),
  uploadId: z.string().min(1),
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

  const { path, uploadId } = parsed.data;

  if (!isLessonUploadPath(path, orgId!, id)) {
    return NextResponse.json({ error: "Invalid upload path" }, { status: 403 });
  }

  // Abort FIRST — freeing the billable parts is the whole point of this route.
  //
  // ── The completed-upload race ────────────────────────────────────────────
  // `AbortMultipartUpload` only frees an upload that is still IN PROGRESS. If
  // the leader cancelled in the window between the final part landing and
  // `CompleteMultipartUpload` returning, the upload is already finished — S3
  // answers `NoSuchUpload` and the finished OBJECT is left behind. Nothing ever
  // points at it (the lesson is only PATCHed after a SUCCESSFUL complete), and
  // the `AbortIncompleteMultipartUpload` lifecycle rule does NOT reap it — that
  // rule only ever targets *incomplete* uploads. So it would bill forever.
  //
  // `NoSuchUpload` is therefore not an error here, it is a different cleanup
  // verb: delete the object instead. Doing this server-side closes the race no
  // matter how the client is timed.
  try {
    await abortMultipartUpload(path, uploadId);
  } catch (err) {
    if (!isNoSuchUploadError(err)) throw err;
    // Already completed (or already aborted). Remove the object if one landed.
    // Best-effort: a genuinely absent key also 204s, so this is safe either way.
    try {
      await deleteStorageObject(path);
    } catch (deleteErr) {
      console.error(
        `[lesson multipart/abort] upload ${uploadId} for lesson ${id} was already ` +
          `complete and DeleteObject failed for ${path}:`,
        deleteErr,
      );
    }
  }

  // ── Prove storage is clear; never assume it ──────────────────────────────
  // S3 bills TWO distinct things here and one check cannot cover both:
  //
  //   1. A completed OBJECT at the key. Proved absent by HeadObject.
  //   2. Leftover PARTS of an incomplete upload. These are NOT objects, never
  //      appear in HeadObject, and are billed independently. A successful
  //      `AbortMultipartUpload` does not fully guarantee their removal either:
  //      AWS documents that when part uploads are still in flight against the
  //      same uploadId, abort can return success while those late parts land
  //      afterwards, and the remedy is to call abort again.
  //
  // Both probes fail CLOSED: `objectExists` returns false only on a genuine 404
  // and rethrows otherwise, and an unreadable part list is treated as "parts
  // may remain". A throttled or broken check can never read as "absent".
  let objectCleared = false;
  try {
    objectCleared = !(await objectExists(path));
  } catch (headErr) {
    console.error(
      `[lesson multipart/abort] could not verify the object at ${path} ` +
        `for lesson ${id}:`,
      headErr,
    );
  }

  /**
   * True when the upload holds no billable parts. A `NoSuchUpload` here is the
   * GOOD outcome — the upload is gone, so nothing is accruing.
   */
  const partsAreClear = async (): Promise<boolean> => {
    try {
      return (await listMultipartParts(path, uploadId)).length === 0;
    } catch (err) {
      if (isNoSuchUploadError(err)) return true;
      console.error(
        `[lesson multipart/abort] could not list parts for upload ${uploadId} ` +
          `(lesson ${id}):`,
        err,
      );
      return false;
    }
  };

  let partsCleared = await partsAreClear();
  if (!partsCleared) {
    // AWS's documented remedy for parts that landed after an abort: abort
    // again. Exactly one retry — bounded on purpose, since a loop here would
    // hold a user-facing cancel request open against a persistently unhealthy
    // bucket.
    try {
      await abortMultipartUpload(path, uploadId);
    } catch (retryErr) {
      if (!isNoSuchUploadError(retryErr)) {
        console.error(
          `[lesson multipart/abort] retry abort failed for upload ${uploadId} ` +
            `(lesson ${id}):`,
          retryErr,
        );
      }
    }
    partsCleared = await partsAreClear();
  }

  const storageCleared = objectCleared && partsCleared;

  if (!storageCleared) {
    console.error(
      `[lesson multipart/abort] storage NOT clear for lesson ${id} at ${path} ` +
        `(upload ${uploadId}) — object cleared: ${objectCleared}, parts cleared: ` +
        `${partsCleared}. This bills until removed; the key is named here because ` +
        `nothing in the database records it.`,
    );
  }

  // Still a 200: the leader's cancel DID happen — the upload stopped and
  // nothing will be attached. Failing here would show an error toast for a
  // successful cancel, which is the exact behaviour this flow was built to
  // avoid. `storageCleared` reports the truth for callers and telemetry
  // without turning a user action into an error.
  return NextResponse.json({ aborted: true, storageCleared });
}

/**
 * Abort also does real S3 work — it verifies storage is clear via
 * `objectExists` + `listMultipartParts` (paginating) before releasing, and may
 * retry the abort once. Give it room; a cancel that 504s leaves billable parts
 * behind, which is the exact cost this route exists to prevent.
 */
export const maxDuration = 300;

export const POST = routeHandler(
  "community/courses/lessons/[id]/multipart/abort POST",
  postHandler,
);
