/**
 * POST /api/videos/multipart/abort
 *
 * Discard an in-progress multipart upload — called when the user hits the X
 * mid-upload, and on any unrecoverable client-side error.
 *
 * THIS IS NOT OPTIONAL HOUSEKEEPING. The parts already pushed to an incomplete
 * multipart upload are stored and BILLED by S3 indefinitely. They do not appear
 * in an object listing, so the charge accrues silently and is genuinely hard to
 * notice. A cancel path without this route would turn every cancelled 222 MB
 * upload into permanent invisible storage cost.
 *
 * OWNERSHIP: `storagePath` comes from the `Video` row, scoped to the session
 * user — never from the request body.
 *
 * The pre-created `Video` row is deleted too, so a cancelled upload does not
 * leave a row pointing at a key that was never assembled. That delete is
 * narrowly scoped: it will not fire if the video has already been attached to a
 * scheduled post or a unified video, which would mean this is not really an
 * abandoned upload.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import {
  abortMultipartUpload,
  deleteStorageObject,
  listMultipartParts,
  objectExists,
} from "@/lib/storage";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";

const schema = z.object({
  videoId: z.string().min(1),
  uploadId: z.string().min(1),
});

/**
 * True when S3 says the multipart upload no longer exists — it either already
 * completed (the race this route has to survive) or was already aborted.
 *
 * Matched on `name`/`Code` rather than the message: the AWS SDK v3 surfaces
 * this as a `NoSuchUpload` service exception, and the human-readable message
 * is not part of the contract. `$metadata.httpStatusCode === 404` is the
 * belt-and-braces arm for a transport that loses the code.
 */
function isNoSuchUploadError(err: unknown): boolean {
  const e = err as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  } | null;
  return (
    e?.name === "NoSuchUpload" ||
    e?.Code === "NoSuchUpload" ||
    e?.$metadata?.httpStatusCode === 404
  );
}

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await parseJsonBody(req);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const { videoId, uploadId } = parsed.data;

  const video = await prisma.video.findFirst({
    where: { id: videoId, userId: userId! },
    select: { id: true, storagePath: true },
  });
  if (!video) {
    // Already gone (double-cancel, or the row was never created). Idempotent:
    // a cancel must never surface an error to a user who just clicked X.
    return NextResponse.json({ aborted: false });
  }

  // Abort FIRST — freeing the billable parts is the whole point of this route,
  // and it must not be skipped because the row cleanup below had a problem.
  //
  // ── The completed-upload race ────────────────────────────────────────────
  // `AbortMultipartUpload` only frees an upload that is still IN PROGRESS. If
  // the user cancelled in the window between the final part landing and
  // `CompleteMultipartUpload` returning, the upload is already finished — S3
  // answers `NoSuchUpload` and the finished OBJECT is left behind. That is the
  // worst possible outcome: we then delete the Video row below, so a full
  // (up to 500 MB) object bills indefinitely with nothing in the system
  // pointing at it, and the `AbortIncompleteMultipartUpload` lifecycle rule
  // does NOT reap it — that rule only ever targets *incomplete* uploads.
  //
  // So `NoSuchUpload` is not an error here, it is a different cleanup verb:
  // delete the object instead. Doing this server-side closes the race no
  // matter how the client is timed, which is why it belongs here rather than
  // only in the uploader.
  try {
    await abortMultipartUpload(video.storagePath, uploadId);
  } catch (err) {
    if (!isNoSuchUploadError(err)) throw err;
    // Already completed (or already aborted). Remove the object if one landed.
    // Best-effort: a genuinely absent key also 204s, so this is safe either way.
    // The verification below is what actually decides the outcome, so a failure
    // here only needs logging, not its own flag.
    try {
      await deleteStorageObject(video.storagePath);
    } catch (deleteErr) {
      console.error(
        `[multipart/abort] upload ${uploadId} for video ${video.id} was already ` +
          `complete and DeleteObject failed for ${video.storagePath}:`,
        deleteErr,
      );
    }
  }

  // ── Prove storage is clear; never assume it ──────────────────────────────
  // This gates an IRREVERSIBLE delete of the only pointer this system has to
  // an S3 key, so it must be established rather than initialised optimistically.
  //
  // S3 bills TWO distinct things here, and one check cannot cover both:
  //
  //   1. A completed OBJECT at the key. Proved absent by HeadObject.
  //   2. Leftover PARTS of an incomplete upload. These are NOT objects, never
  //      appear in HeadObject, and are billed independently. A successful
  //      `AbortMultipartUpload` does not fully guarantee their removal either:
  //      AWS documents that when part uploads are still in flight against the
  //      same uploadId, abort can return success while those late parts land
  //      afterwards, and the remedy is to call abort again.
  //
  // Both are checked, and both must come back clear. Naming them separately is
  // deliberate — a single `storageCleared` derived from HeadObject alone
  // claimed more than it proved, which is exactly how (2) would be released.
  //
  // Both probes fail CLOSED: `objectExists` returns false only on a genuine 404
  // and rethrows otherwise, and an unreadable part list is treated as "parts
  // may remain". A throttled or broken check can never read as "absent".
  let objectCleared = false;
  try {
    objectCleared = !(await objectExists(video.storagePath));
  } catch (headErr) {
    console.error(
      `[multipart/abort] could not verify the object at ${video.storagePath} ` +
        `for video ${video.id}:`,
      headErr,
    );
  }

  /**
   * True when the upload holds no billable parts. A `NoSuchUpload` here is the
   * GOOD outcome — the upload is gone, so nothing is accruing.
   */
  const partsAreClear = async (): Promise<boolean> => {
    try {
      return (await listMultipartParts(video.storagePath, uploadId)).length === 0;
    } catch (err) {
      if (isNoSuchUploadError(err)) return true;
      console.error(
        `[multipart/abort] could not list parts for upload ${uploadId} ` +
          `(video ${video.id}):`,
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
    // bucket. If it is still not clear, the row is kept and the log below is
    // the recovery signal.
    try {
      await abortMultipartUpload(video.storagePath, uploadId);
    } catch (retryErr) {
      if (!isNoSuchUploadError(retryErr)) {
        console.error(
          `[multipart/abort] retry abort failed for upload ${uploadId} ` +
            `(video ${video.id}):`,
          retryErr,
        );
      }
    }
    partsCleared = await partsAreClear();
  }

  const storageCleared = objectCleared && partsCleared;

  if (!storageCleared) {
    console.error(
      `[multipart/abort] storage NOT clear for video ${video.id} at ` +
        `${video.storagePath} (upload ${uploadId}) — object cleared: ` +
        `${objectCleared}, parts cleared: ${partsCleared}. This bills until ` +
        `removed. The Video row is being kept deliberately so the key stays ` +
        `recoverable.`,
    );
  }

  // Row cleanup is best-effort AND conditional.
  //
  // The `storageCleared` guard is the whole point: this row carries
  // `storagePath`, which is the ONLY record anywhere that a given S3 key
  // belongs to this upload. Deleting it while the object survives converts a
  // tracked, recoverable orphan into an invisible one — a key that bills
  // indefinitely and can now only be found by manually listing the bucket.
  // Nothing sweeps for that: `AbortIncompleteMultipartUpload` ignores
  // completed objects, and every other cleanup path in this codebase starts
  // from a Video row.
  //
  // So when storage is NOT provably clear, we deliberately leak a small DB row
  // instead of a large S3 object. A stale Video row costs bytes and is
  // reconcilable from `storagePath`; an untracked object costs money forever.
  // That trade only goes one way.
  if (storageCleared) {
    try {
      await prisma.video.deleteMany({
        where: {
          id: video.id,
          userId: userId!,
          scheduledPosts: { none: {} },
          unifiedVideos: { none: {} },
        },
      });
    } catch {
      /* orphan row is harmless next to the storage charge we just freed */
    }
  }

  // Still a 200: the user's cancel DID happen — the upload stopped and nothing
  // will publish. Failing here would show an error toast for a successful
  // cancel, which is the exact behaviour this flow was built to avoid.
  // `storageCleared` reports the truth for callers and telemetry without
  // turning a user action into an error.
  return NextResponse.json({ aborted: true, storageCleared });
}

export const POST = withJsonErrorBoundary("videos/multipart/abort POST", postHandler);
