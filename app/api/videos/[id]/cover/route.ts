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
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { routeHandler } from "@/lib/api/json-boundary";
import { deleteStorageObject, getPublicUrl, uploadBuffer } from "@/lib/storage";
import {
  coverSourceStoragePath,
  coverStoragePath,
  isAllowedCoverMime,
  MAX_COVER_IMAGE_BYTES,
  MAX_COVER_IMAGE_LABEL,
} from "@/lib/posts/cover";
import { isNoCrop, parseCoverCrop, type CoverCrop } from "@/lib/posts/cover-crop";
import { cropCoverImage } from "@/lib/posts/cover-crop-image";
import { downloadFile } from "@/lib/storage";

type Params = { params: Promise<{ id: string }> };

/** The response shape both verbs return, so the client has one thing to read. */
function coverState(
  video: {
    coverImagePath: string | null;
    coverFrameMs: number | null;
    coverCrop: unknown;
  },
  userId: string,
  videoId: string,
) {
  return {
    frameMs: video.coverFrameMs,
    imageUrl: video.coverImagePath ? getPublicUrl(video.coverImagePath) : null,
    // How it was framed. Null for every cover saved before crops existed, and
    // the picker reads null as "the whole frame", which is what those covers
    // publish.
    crop: parseCoverCrop(video.coverCrop),
    // The UNCROPPED upload, so re-opening the picker adjusts the original
    // rather than cropping the crop. Null for a frame cover (the filmstrip is
    // the source there) and, harmlessly, for images uploaded before this
    // existed — the picker falls back to `imageUrl` when it 404s.
    sourceImageUrl: video.coverImagePath
      ? getPublicUrl(coverSourceStoragePath(userId, videoId))
      : null,
  };
}

async function getHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const video = await prisma.video.findFirst({
    where: { id, userId: userId! },
    select: { coverImagePath: true, coverFrameMs: true, coverCrop: true },
  });
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }
  return NextResponse.json(coverState(video, userId!, id));
}

/**
 * A crop is three numbers and is validated by `parseCoverCrop`, which CLAMPS
 * rather than rejects — a slider that overshoots by a rounding error should
 * frame the cover, not fail the save. zod only has to see an object here.
 */
const cropField = z.unknown().optional();

const jsonSchema = z.union([
  z.object({ frameMs: z.number().int().min(0), crop: cropField }),
  z.object({ clear: z.literal(true) }),
  // Re-frame whatever cover is already saved, without re-picking or
  // re-uploading it. This is the "I usually like to zoom up a little" path.
  z.object({ crop: z.unknown() }),
]);

/**
 * `{ z: 1 }` is stored as NULL.
 *
 * One representation of "unchanged" means a cover that was never zoomed is
 * indistinguishable from one zoomed back out, and neither costs a render.
 */
function cropForDb(crop: CoverCrop | null): CoverCrop | null {
  return isNoCrop(crop) ? null : crop;
}

/** The same value as a Prisma JSON column write. `DbNull` is "no crop". */
function cropColumn(
  crop: CoverCrop | null,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return crop
    ? ({ z: crop.z, x: crop.x, y: crop.y } as unknown as Prisma.InputJsonValue)
    : Prisma.DbNull;
}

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
    select: {
      id: true,
      coverImagePath: true,
      coverFrameMs: true,
      coverCrop: true,
      durationSec: true,
    },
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

    // An upload may arrive already framed (the picker sends the zoom it was
    // showing). The ORIGINAL is kept beside it either way, so a later
    // adjustment re-crops the source instead of the crop.
    const cropRaw = form.get("crop");
    const crop = cropForDb(
      parseCoverCrop(
        typeof cropRaw === "string" ? safeJson(cropRaw) : null,
      ),
    );
    await uploadBuffer(
      coverSourceStoragePath(userId!, video.id),
      bytes,
      blob.type || "image/jpeg",
    );

    if (crop) {
      const cropped = await cropCoverImage(bytes, crop).catch(() => null);
      if (!cropped) {
        return NextResponse.json(
          { error: "We could not read that image" },
          { status: 415 },
        );
      }
      await uploadBuffer(path, cropped.bytes, cropped.contentType);
    } else {
      // No crop: byte-for-byte what was uploaded, exactly as before.
      await uploadBuffer(path, bytes, blob.type || "image/jpeg");
    }

    const updated = await prisma.video.update({
      where: { id: video.id },
      // Setting an image cover CLEARS the frame choice. Never both.
      data: {
        coverImagePath: path,
        coverFrameMs: null,
        coverCrop: cropColumn(crop),
      },
      select: { coverImagePath: true, coverFrameMs: true, coverCrop: true },
    });
    return NextResponse.json(coverState(updated, userId!, video.id));
  }

  // ── Pick a frame, re-frame, or clear ────────────────────────────────────
  const parsed = jsonSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid cover request" }, { status: 400 });
  }
  const body = parsed.data;

  // ── Re-frame the cover that is already saved ────────────────────────────
  // No new frame and no new file, so nothing here may delete the existing
  // cover: this is the creator nudging the zoom on what they already chose.
  if (!("clear" in body) && !("frameMs" in body)) {
    const crop = cropForDb(parseCoverCrop(body.crop));

    if (video.coverImagePath) {
      // Re-crop the UNTOUCHED original. Falling back to the published bytes
      // covers images uploaded before `.src` existed; those are uncropped
      // anyway, so it is the same picture.
      const source = await readCoverSource(userId!, video.id, video.coverImagePath);
      if (!source) {
        return NextResponse.json(
          { error: "We could not read that cover image" },
          { status: 409 },
        );
      }
      const path = coverStoragePath(userId!, video.id);
      if (crop) {
        const cropped = await cropCoverImage(source, crop).catch(() => null);
        if (!cropped) {
          return NextResponse.json(
            { error: "We could not read that cover image" },
            { status: 415 },
          );
        }
        await uploadBuffer(path, cropped.bytes, cropped.contentType);
      } else {
        // Zoomed back out: republish the original, so "no crop" really is the
        // untouched picture and not the last crop left behind.
        await uploadBuffer(path, source, "image/jpeg");
      }
    } else if (typeof video.coverFrameMs !== "number") {
      return NextResponse.json(
        { error: "Choose a frame or upload an image first" },
        { status: 400 },
      );
    }

    const updated = await prisma.video.update({
      where: { id: video.id },
      data: { coverCrop: cropColumn(crop) },
      select: { coverImagePath: true, coverFrameMs: true, coverCrop: true },
    });
    return NextResponse.json(coverState(updated, userId!, video.id));
  }

  // ORDER IS LOAD-BEARING: validate, then commit the row, and only THEN drop
  // the old objects. Deleting first destroyed the creator's uploaded cover on a
  // REJECTED frame - the 400 below returns without touching the row, so the
  // bytes were gone while `coverImagePath` still pointed at them. Storage is
  // not versioned, so nothing could restore it. The picker clamps `frameMs` to
  // the BROWSER-decoded duration while this checks `durationSec` recorded at
  // upload; those disagree routinely, so an ordinary creator hit it.
  const previousImagePath = video.coverImagePath;

  if ("clear" in body) {
    const updated = await prisma.video.update({
      where: { id: video.id },
      data: {
        coverImagePath: null,
        coverFrameMs: null,
        coverCrop: Prisma.DbNull,
      },
      select: { coverImagePath: true, coverFrameMs: true, coverCrop: true },
    });
    await dropUnreferencedCover(previousImagePath, userId!, video.id);
    return NextResponse.json(coverState(updated, userId!, video.id));
  }

  // A frame past the end of the video would leave the platform to fall back to
  // whatever it likes — reject it here so the creator sees why. `durationSec`
  // is null for rows uploaded before we recorded it; then we cannot check.
  if (
    typeof video.durationSec === "number" &&
    body.frameMs > Math.ceil(video.durationSec * 1000)
  ) {
    return NextResponse.json(
      { error: "That frame is past the end of the video" },
      { status: 400 },
    );
  }

  const updated = await prisma.video.update({
    where: { id: video.id },
    // Setting a frame cover CLEARS the uploaded image. Never both.
    data: {
      coverFrameMs: body.frameMs,
      coverImagePath: null,
      coverCrop: cropColumn(cropForDb(parseCoverCrop(body.crop))),
    },
    select: { coverImagePath: true, coverFrameMs: true, coverCrop: true },
  });
  await dropUnreferencedCover(previousImagePath, userId!, video.id);
  return NextResponse.json(coverState(updated, userId!, video.id));
}

/**
 * Delete the cover objects the row no longer references - the published key
 * AND the untouched original beside it. Call this only AFTER the row is
 * committed: until then the path is still live data. Best effort - a stray
 * object costs bytes, a failed delete must not fail the creator's edit.
 */
async function dropUnreferencedCover(
  path: string | null,
  userId: string,
  videoId: string,
): Promise<void> {
  if (!path) return;
  await deleteStorageObject(path).catch(() => {});
  await deleteStorageObject(coverSourceStoragePath(userId, videoId)).catch(
    () => {},
  );
}

/** `JSON.parse` that answers `null` instead of throwing, for a form field. */
function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * The bytes to crop FROM: the untouched original when there is one, else the
 * published cover (which, for a row that predates `.src`, is the original).
 */
async function readCoverSource(
  userId: string,
  videoId: string,
  publishedPath: string,
): Promise<Buffer | null> {
  for (const key of [coverSourceStoragePath(userId, videoId), publishedPath]) {
    const blob = await downloadFile(key).catch(() => null);
    if (blob) return Buffer.from(await blob.arrayBuffer());
  }
  return null;
}

// ⛳ `routeHandler`, NOT `withJsonErrorBoundary` DIRECTLY (v2 merge, 2026-08-31).
// Same behaviour, correct arity: the tolerant wrapper's optional-first-param
// return type fails Next's route type check (TS2344) the moment a dev or build
// run compiles this route. This route arrived from `main`, which has no
// `routeHandler`; app/__tests__/route-handler-arity-guard.test.ts is what caught
// it on the way in.
export const GET = routeHandler("video cover GET", getHandler);
export const POST = routeHandler("video cover POST", postHandler);
