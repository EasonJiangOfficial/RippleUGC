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
import { abortMultipartUpload, deleteStorageObject } from "@/lib/storage";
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
    try {
      await deleteStorageObject(video.storagePath);
    } catch (deleteErr) {
      console.error(
        `[multipart/abort] upload ${uploadId} for video ${video.id} was already ` +
          `complete and the finished object could not be deleted — ORPHANED at ` +
          `${video.storagePath}, this key bills until removed manually:`,
        deleteErr,
      );
    }
  }

  // Row cleanup is best-effort: the storage cost is already dealt with, and
  // failing the request here would show the user an error for a cancel that
  // actually succeeded.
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

  return NextResponse.json({ aborted: true });
}

export const POST = withJsonErrorBoundary("videos/multipart/abort POST", postHandler);
