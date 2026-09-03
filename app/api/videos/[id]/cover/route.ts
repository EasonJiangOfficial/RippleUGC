/**
 * GET  /api/videos/[id]/cover — the creator's chosen cover for this video.
 * POST /api/videos/[id]/cover — set it, or clear it.
 *
 * ── Why this is not `[id]/thumb` ──────────────────────────────────────────
 * `thumb` writes `Video.thumbnailPath`, our own in-app card image, captured
 * automatically from the player and never a decision anyone made. This route
 * writes the COVER — the still the platform shows before playback, sent to
 * Post for Me as `thumbnail_url` / `thumbnail_timestamp_ms`. Folding the two
 * together would turn every existing auto-capture into a published cover, i.e.
 * silently change how live posts look. They stay separate.
 *
 * ── The three states ──────────────────────────────────────────────────────
 *   { frameMs: n }   -> publish the frame n ms into the video (no storage).
 *   an image upload  -> publish that image (stored in OUR bucket, see below).
 *   { clear: true }  -> no cover; the platform picks its own frame. This is
 *                       also the default for every video, and is exactly the
 *                       behaviour that shipped before covers existed.
 * The two set-states are MUTUALLY EXCLUSIVE: each write nulls the other column,
 * so a media item can never carry both fields.
 *
 * ── Where an uploaded cover lives ─────────────────────────────────────────
 * Our own S3 bucket, at `covers/<userId>/<videoId>.jpg`, through the existing
 * `uploadBuffer` primitive — the same bucket and the same public-URL shaping
 * the video itself already uses, so a platform that can fetch the video can
 * fetch the cover. No new bucket, no new signing scheme.
 *
 * PFM's own `/v1/media/create-upload-url` was considered and rejected: media
 * uploaded there is deleted after 24 hours if it is not attached to a post,
 * and we do not create the PFM post until publish time — so a cover chosen for
 * a post scheduled for next week would be gone before the post existed.
 *
 * ── Storage keys ──────────────────────────────────────────────────────────
 * This route NEVER accepts a storage key from the request. The key is built by
 * `coverStoragePath` from the session's userId and the ownership-checked video
 * id, so there is no client-controlled operand to validate. Keep it that way:
 * the moment a key arrives in a request body, this route owes a validator (see
 * __tests__/security/storage-key-writers-guard.test.ts).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { deleteStorageObject, getPublicUrl, uploadBuffer } from "@/lib/storage";
import {
  coverStoragePath,
  isAllowedCoverMime,
  MAX_COVER_IMAGE_BYTES,
  MAX_COVER_IMAGE_LABEL,
} from "@/lib/posts/cover";

type Params = { params: Promise<{ id: string }> };

/** The response shape both verbs return, so the client has one thing to read. */
function coverState(video: {
  coverImagePath: string | null;
  coverFrameMs: number | null;
}) {
  return {
    frameMs: video.coverFrameMs,
    imageUrl: video.coverImagePath ? getPublicUrl(video.coverImagePath) : null,
  };
}

async function getHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const video = await prisma.video.findFirst({
    where: { id, userId: userId! },
    select: { coverImagePath: true, coverFrameMs: true },
  });
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }
  return NextResponse.json(coverState(video));
}

const jsonSchema = z.union([
  z.object({ frameMs: z.number().int().min(0) }),
  z.object({ clear: z.literal(true) }),
]);

async function postHandler(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const rl = await checkRateLimit(`video-cover:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many cover changes. Please slow down." },
      { status: 429 },
    );
  }

  const video = await prisma.video.findFirst({
    where: { id, userId: userId! },
    select: { id: true, coverImagePath: true, durationSec: true },
  });
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  const contentType = req.headers.get("content-type") ?? "";
  const isUpload = contentType.includes("multipart/form-data");

  // ── Upload an image ─────────────────────────────────────────────────────
  if (isUpload) {
    const form = await req.formData();
    const file = form.get("cover");
    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "No image provided" }, { status: 400 });
    }
    const blob = file as Blob;
    if (!isAllowedCoverMime(blob.type || "")) {
      return NextResponse.json(
        { error: "Cover must be a JPEG, PNG or WebP image" },
        { status: 415 },
      );
    }
    if (blob.size > MAX_COVER_IMAGE_BYTES) {
      return NextResponse.json(
        { error: `Cover image must be under ${MAX_COVER_IMAGE_LABEL}` },
        { status: 413 },
      );
    }

    // One key per video, so re-uploading overwrites rather than accumulating.
    // Stored as-is under a .jpg key; the platforms sniff the bytes, and the
    // key is only ever read back through `getPublicUrl`.
    const path = coverStoragePath(userId!, video.id);
    const bytes = Buffer.from(await blob.arrayBuffer());
    // Re-check the real byte count. `blob.size` is what the client declared on
    // a form part; this is what actually arrived.
    if (bytes.byteLength > MAX_COVER_IMAGE_BYTES) {
      return NextResponse.json(
        { error: `Cover image must be under ${MAX_COVER_IMAGE_LABEL}` },
        { status: 413 },
      );
    }
    await uploadBuffer(path, bytes, blob.type || "image/jpeg");

    const updated = await prisma.video.update({
      where: { id: video.id },
      // Setting an image cover CLEARS the frame choice. Never both.
      data: { coverImagePath: path, coverFrameMs: null },
      select: { coverImagePath: true, coverFrameMs: true },
    });
    return NextResponse.json(coverState(updated));
  }

  // ── Pick a frame, or clear ──────────────────────────────────────────────
  const parsed = jsonSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid cover request" }, { status: 400 });
  }

  // ⚠️ ORDER IS LOAD-BEARING: validate, then commit the row, and only THEN drop
  // the old object. Deleting first destroyed the creator's uploaded cover on a
  // REJECTED frame — the 400 below returns without touching the row, so the
  // bytes were gone while `coverImagePath` still pointed at them. Storage is
  // not versioned, so nothing could restore it. The picker clamps `frameMs` to
  // the BROWSER-decoded duration while this checks `durationSec` recorded at
  // upload; those disagree routinely, so an ordinary creator hit it.
  const previousImagePath = video.coverImagePath;

  if ("clear" in parsed.data) {
    const updated = await prisma.video.update({
      where: { id: video.id },
      data: { coverImagePath: null, coverFrameMs: null },
      select: { coverImagePath: true, coverFrameMs: true },
    });
    await dropUnreferencedCover(previousImagePath);
    return NextResponse.json(coverState(updated));
  }

  // A frame past the end of the video would leave the platform to fall back to
  // whatever it likes — reject it here so the creator sees why. `durationSec`
  // is null for rows uploaded before we recorded it; then we cannot check.
  if (
    typeof video.durationSec === "number" &&
    parsed.data.frameMs > Math.ceil(video.durationSec * 1000)
  ) {
    return NextResponse.json(
      { error: "That frame is past the end of the video" },
      { status: 400 },
    );
  }

  const updated = await prisma.video.update({
    where: { id: video.id },
    // Setting a frame cover CLEARS the uploaded image. Never both.
    data: { coverFrameMs: parsed.data.frameMs, coverImagePath: null },
    select: { coverImagePath: true, coverFrameMs: true },
  });
  await dropUnreferencedCover(previousImagePath);
  return NextResponse.json(coverState(updated));
}

/**
 * Delete a cover object the row no longer references. Call this only AFTER the
 * row is committed: until then the path is still live data. Best effort — a
 * stray object costs bytes, a failed delete must not fail the creator's edit.
 */
async function dropUnreferencedCover(path: string | null): Promise<void> {
  if (!path) return;
  await deleteStorageObject(path).catch(() => {});
}

export const GET = withJsonErrorBoundary("video cover GET", getHandler);
export const POST = withJsonErrorBoundary("video cover POST", postHandler);
