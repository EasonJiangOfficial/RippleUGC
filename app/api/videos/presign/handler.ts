/**
 * POST /api/videos/presign
 *
 * Step 1 of the upload flow.
 * Client sends { filename, contentType, sizeBytes } and receives a
 * signed Supabase Storage upload URL + the videoId to reference after upload.
 *
 * Task #131: the presigned PUT now binds `contentType`/`sizeBytes` INTO the
 * signature (see `createSignedUploadUrl`), so a request that PUTs a body
 * bigger (or smaller) than the declared size gets `SignatureDoesNotMatch`
 * from S3 itself, before a byte is stored — closing the "declare 1 byte, PUT
 * 500 MB" cost/abuse vector this route previously left open.
 *
 * KNOWN GAP, DELIBERATELY OUT OF SCOPE HERE: there is still no post-upload
 * `headObject` re-verification for this route. The `Video` row is created
 * (above, with the client's claimed `sizeBytes`/`mimeType`) BEFORE the PUT
 * even happens, and there is no confirm/callback step afterwards — the
 * client just PUTs and moves on. Adding one is a real architectural change
 * (new confirm endpoint + frontend wiring in `VideoUploadSection.tsx` /
 * `PlannerSlideout.tsx`), not a caller-level tweak, so it is left as a
 * follow-up rather than rushed into this ticket. The signature binding above
 * is what actually closes the size-based abuse vector for this route; the
 * head-check is defense-in-depth the other callers get and this one doesn't
 * yet.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { requireSession } from "@/lib/session";
import { createSignedUploadUrl, headObject } from "@/lib/storage";
import { prisma } from "@/lib/prisma";
import { canUploadVideo, incrementUploadCount } from "@/lib/plan";
import { checkRateLimit } from "@/lib/rate-limit";
import { parseJsonBody } from "@/lib/api/json-boundary";
// Shared with app/api/videos/multipart/create — the two upload routes MUST
// enforce the same caps, so neither owns them privately any more.
import {
  isAllowedVideoMime,
  MAX_VIDEO_SIZE_BYTES,
  MAX_VIDEO_SIZE_LABEL,
} from "@/lib/videos/upload-limits";

const schema = z.object({
  filename: z.string().min(1),
  contentType: z.string(),
  sizeBytes: z.number().int().positive(),
  // Opt-in, sent only by the MCP create_upload tool. Default off: the app is unchanged.
  reuseUnfinished: z.boolean().optional(),
});

const REUSE_WINDOW_MS = 60 * 60 * 1000;

/**
 * The same user's row for this same file from the last 60 minutes whose PUT
 * never landed (no object in storage). A storage error is not proof the
 * object is missing, so it reuses nothing.
 *
 * Residual cases, accepted (no schema change):
 * - A row that `multipart/create` pre-created looks the same as a presign row
 *   (same columns, same key scheme; its `uploadId` is never stored), so there is
 *   no reliable way to exclude it. While an app multipart upload of the same
 *   file is still in flight, this may hand out a single PUT for that key: the
 *   last of the PUT and `CompleteMultipartUpload` to land is the object. When
 *   AbortMultipartUpload answers NoSuchUpload, abort first deletes whatever
 *   object is at the key (multipart/abort/handler.ts, the NoSuchUpload catch),
 *   which can be a completed reused PUT.
 *   `multipart/abort` deletes the row only when storage is proven clear (HEAD
 *   404 and no parts left) and no post or UnifiedVideo references it
 *   (multipart/abort/handler.ts, the `storageCleared` block); then that
 *   videoId reads not found. If the reused PUT lands AFTER abort deleted the
 *   row, the object is untracked: an orphan no sweep finds, which costs
 *   storage until someone lists the bucket.
 * - Two concurrent PUTs to a reused key carry the same file (size and type are
 *   signed in), so the last write wins.
 */
async function unfinishedRow(userId: string, filename: string, sizeBytes: number, contentType: string) {
  const row = await prisma.video.findFirst({
    where: { userId, filename, sizeBytes: BigInt(sizeBytes), mimeType: contentType, clipsDeletedAt: null, createdAt: { gte: new Date(Date.now() - REUSE_WINDOW_MS) } },
    select: { id: true, storagePath: true },
    orderBy: { createdAt: "desc" },
  });
  if (!row) return null;
  try {
    return (await headObject(row.storagePath)) === null ? row : null;
  } catch {
    return null;
  }
}

export async function presignVideoHandler(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const rl = await checkRateLimit(`presign:${userId}`, { maxRequests: 20, windowSec: 60 });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many upload requests. Please slow down." }, { status: 429 });
  }

  const body = await parseJsonBody(req);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const { filename, contentType, sizeBytes, reuseUnfinished } = parsed.data;

  if (!isAllowedVideoMime(contentType)) {
    return NextResponse.json({ error: "Unsupported video format" }, { status: 415 });
  }
  if (sizeBytes > MAX_VIDEO_SIZE_BYTES) {
    return NextResponse.json(
      { error: `File exceeds ${MAX_VIDEO_SIZE_LABEL} limit` },
      { status: 413 },
    );
  }

  // Enforce daily upload limit (shares the posts/day cap: 3 Free / 10 Pro /
  // 25 Max / active trial = Max).
  const uploadCheck = await canUploadVideo(userId!);
  if (!uploadCheck.allowed) {
    return NextResponse.json({ error: uploadCheck.reason }, { status: 429 });
  }

  // A retried agent upload of the same file: a new signed PUT for the same row,
  // with no new row and no upload counted. Every check above still ran.
  if (reuseUnfinished === true) {
    const unfinished = await unfinishedRow(userId!, filename, sizeBytes, contentType);
    if (unfinished) {
      const uploadUrl = await createSignedUploadUrl(unfinished.storagePath, contentType, sizeBytes);
      return NextResponse.json({ videoId: unfinished.id, uploadUrl });
    }
  }

  const videoId = createId();
  const ext = filename.split(".").pop() ?? "mp4";
  const storagePath = `${userId!}/${videoId}.${ext}`;

  // Pre-create the video record so we have an ID to reference
  await prisma.video.create({
    data: {
      id: videoId,
      userId: userId!,
      filename,
      storagePath,
      sizeBytes: BigInt(sizeBytes),
      mimeType: contentType,
    },
  });

  // Task #131: bind the validated size (and type) INTO the signature, not just
  // into this row. Without this, `sizeBytes`/`contentType` above constrained
  // only a client that chose to be honest — a request declaring `sizeBytes: 1`
  // could still PUT up to 500 MB (or more) through this same URL and S3 would
  // accept it, because nothing about the actual byte count was in
  // `X-Amz-SignedHeaders`. `createSignedUploadUrl`'s optional third argument
  // closes that: S3 recomputes the signature from the request's real
  // `Content-Length` and rejects any mismatch before storing a byte.
  const uploadUrl = await createSignedUploadUrl(storagePath, contentType, sizeBytes);

  // Track the upload against the daily limit
  await incrementUploadCount(userId!);

  return NextResponse.json({ videoId, uploadUrl });
}

