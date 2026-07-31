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

  // ── Prove the key is clear; never assume it ──────────────────────────────
  // This flag gates an IRREVERSIBLE delete of the only pointer this system has
  // to an S3 key, so it has to be established, not initialised optimistically.
  // Previously it defaulted to `true` and was only ever falsified, which meant
  // the success path asserted "storage is clear" without ever checking — and a
  // successful `AbortMultipartUpload` does not by itself prove no object sits
  // at the key.
  //
  // `objectExists` is the right primitive because it fails CLOSED: it returns
  // false only on a genuine 404 and rethrows every other error, so a broken or
  // throttled check can never masquerade as "absent". Both branches above
  // funnel through it, so one rule decides the outcome regardless of path.
  //
  // SCOPE, stated precisely: HeadObject proves no completed OBJECT remains. It
  // says nothing about leftover *parts* from an incomplete upload — those are
  // not objects and never appear here. That gap is exactly what the bucket's
  // `AbortIncompleteMultipartUpload` lifecycle rule is for, and it is why that
  // rule is still worth adding even though it could not have caught the
  // completed-object orphan this route now handles. The two cover disjoint
  // halves: this check covers what would be untracked and permanent, the
  // lifecycle rule covers what is invisible but self-expiring.
  let storageCleared = false;
  try {
    storageCleared = !(await objectExists(video.storagePath));
  } catch (headErr) {
    // Cannot prove it is gone, so treat it as present. Keeping a stale row is
    // recoverable; releasing it while an object survives is not.
    storageCleared = false;
    console.error(
      `[multipart/abort] could not verify ${video.storagePath} is clear for ` +
        `video ${video.id} — keeping the Video row so the key stays tracked:`,
      headErr,
    );
  }

  if (!storageCleared) {
    console.error(
      `[multipart/abort] object REMAINS at ${video.storagePath} (video ` +
        `${video.id}, upload ${uploadId}) and bills until removed. The Video ` +
        `row is being kept deliberately so the key is still recoverable.`,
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
