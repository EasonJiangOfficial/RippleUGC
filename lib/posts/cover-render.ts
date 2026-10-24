/**
 * Turning a CROPPED FRAME into an image, at publish time.
 *
 * ── Why here and not at save time ─────────────────────────────────────────
 * A cropped frame has to become real pixels somewhere: Post for Me takes
 * either a `thumbnail_url` or a `thumbnail_timestamp_ms`, and a TIMESTAMP
 * CANNOT CARRY A CROP — the platform re-decides the framing, which is the
 * exact "it pre cuts it" the creator complained about. So the frame must be
 * decoded, cropped and uploaded as an image.
 *
 * Only ffmpeg can decode it, and ffmpeg has never run inside the Next app
 * (@ffmpeg-installer's binary is not traced into a Vercel function). The two
 * places that leaves are the filmstrip worker — which would mean an async job,
 * a poll, and a window where the row says "cropped" while the bucket says
 * nothing — or the PUBLISH worker, which already runs ffmpeg
 * (`ensureInstagramCompatible`) and is the last moment the answer is needed.
 *
 * The publish worker wins because it has NO intermediate state to get wrong.
 * There is never a moment where a saved crop has no matching image, so a
 * publish can never race a half-finished render and send the wrong framing.
 *
 * ── An UPLOADED image does not come through here ──────────────────────────
 * It does not need to: an image can be cropped where it already sits, with
 * sharp, at save time (see lib/posts/cover-crop-image.ts). `coverImagePath`
 * therefore ALWAYS points at the exact bytes we send. Only a frame is
 * unresolvable until something decodes the video.
 *
 * ── Failure degrades, never fails the publish ─────────────────────────────
 * If the render throws, the caller keeps the plain `{ frameMs }` cover — the
 * uncropped frame, i.e. exactly what shipped before this feature. A cover is
 * not worth failing a post over, and an uncropped frame is honest in a way a
 * WRONG crop would not be.
 */
import {
  coverCropRect,
  coverCropTag,
  isNoCrop,
  NO_CROP,
  parseCoverCrop,
  COVER_RENDER_WIDTH,
  type CoverCrop,
} from "@/lib/posts/cover-crop";
import { parseFilmstripProbe } from "@/lib/posts/filmstrip";
import type { MediaCover } from "@/lib/providers/types";

/** The rendered cover's bucket key. A NEW key, never an overwrite of a source. */
export function renderedCoverStoragePath(
  userId: string,
  videoId: string,
  frameMs: number,
  crop: CoverCrop,
): string {
  return `covers/${userId}/${videoId}.${coverCropTag(frameMs, crop)}.jpg`;
}

/**
 * One still, cropped.
 *
 * `-ss` BEFORE `-i` for the same reason the filmstrip does it: an INPUT seek
 * jumps to the keyframe instead of decoding the file from byte zero. `url` is
 * a LOCAL path: the worker's static ffmpeg segfaults on any hostname, see
 * lib/posts/filmstrip.ts "Why the source is DOWNLOADED first".
 *
 * The crop rectangle arrives already computed by `coverCropRect` — the SAME
 * function the picker's preview is drawn from. That shared call is the whole
 * "what you saw is what we send" guarantee; do not re-derive the numbers here.
 */
export function buildCoverCropArgs(args: {
  url: string;
  atMs: number;
  rect: { left: number; top: number; width: number; height: number };
  outputPath: string;
}): string[] {
  const { url, atMs, rect, outputPath } = args;
  const filter =
    `crop=${rect.width}:${rect.height}:${rect.left}:${rect.top},` +
    // Never ENLARGE. Upscaling a cover invents detail and looks worse than the
    // smaller image the platform would have scaled itself.
    `scale='min(${COVER_RENDER_WIDTH},iw)':-2`;
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-ss",
    (atMs / 1000).toFixed(3),
    "-i",
    url,
    "-frames:v",
    "1",
    "-vf",
    filter,
    "-q:v",
    "3",
    "-y",
    outputPath,
  ];
}

export interface CoverRenderDeps {
  /** Copy the source object to a local path. ffmpeg never gets a URL. */
  downloadSource(storagePath: string, localPath: string): Promise<void>;
  probe(input: string): Promise<unknown>;
  runFfmpeg(args: string[]): Promise<void>;
  uploadLocalFile(key: string, localPath: string, contentType: string): Promise<void>;
  objectExists(key: string): Promise<boolean>;
  publicUrl(key: string): string | null;
  makeTempDir(): Promise<string>;
  removeTempDir(dir: string): Promise<void>;
  joinPath(dir: string, name: string): string;
}

/** The columns this needs off a `Video`. */
export interface CoverRenderVideo {
  id: string;
  userId: string;
  storagePath: string;
  coverFrameMs: number | null;
  coverCrop: unknown;
}

/**
 * Resolve the cover to SEND, applying a saved crop when there is one.
 *
 * Returns `base` untouched for every row that has no crop — which is every row
 * written before 2026-09-01, so no existing scheduled post changes behaviour.
 */
export async function applyCoverCrop(
  base: MediaCover | undefined,
  video: CoverRenderVideo | null | undefined,
  deps: CoverRenderDeps,
  onWarn?: (message: string) => void,
): Promise<MediaCover | undefined> {
  if (!video) return base;
  // Only the FRAME branch needs work. An uploaded image was already cropped by
  // sharp at save time, so `base.imageUrl` is the cropped bytes.
  if (!base || typeof base.frameMs !== "number") return base;

  const crop = parseCoverCrop(video.coverCrop);
  if (isNoCrop(crop)) return base;

  const key = renderedCoverStoragePath(
    video.userId,
    video.id,
    base.frameMs,
    crop!,
  );

  try {
    // A retry of the same publish, or a second target on the same post, finds
    // the object already there. The key is derived from the crop, so a hit is
    // always the RIGHT pixels and never a stale earlier framing.
    if (!(await deps.objectExists(key))) {
      await renderCroppedFrame(video.storagePath, base.frameMs, crop!, key, deps);
    }
    const imageUrl = deps.publicUrl(key);
    if (!imageUrl) return base;
    return { imageUrl };
  } catch (err) {
    onWarn?.(
      `Could not render the cropped cover (${err instanceof Error ? err.message : String(err)}) — sending the uncropped frame`,
    );
    return base;
  }
}

/**
 * ═══ THE SAME FRAME GRAB, FOR A HUMAN WHO CANNOT DECODE AN OFFSET ══════════
 *
 * {@link applyCoverCrop} exists for the API rail, where a bare `frameMs` is a
 * perfectly good answer and only a CROP needs pixels. The boosted rail hands
 * off to a person, who needs an image either way — so this renders the frame
 * whether or not there is a crop, and returns the bucket key it wrote.
 *
 * NO CROP IS NOT A SPECIAL CASE: `coverCropRect(w, h, NO_CROP)` is the centred
 * 9:16 fit a platform would perform on its own, so the uncropped branch is the
 * cropped one with `z = 1`. One code path, one thing to get right.
 *
 * ⛔ WHERE THIS RUNS: the housekeeping worker, never Next. ffmpeg has never run
 * inside the Next app (@ffmpeg-installer's binary is not traced into a Vercel
 * function) — the constraint the module docblock above already documents. The
 * boosted rail never reaches the PUBLISH worker either, which is why the
 * publish-time hook cannot serve it; `worker/cover-still.ts` is the home.
 *
 * Idempotent by key: the key carries the frame AND the crop, so a hit is always
 * the RIGHT pixels and never a stale earlier framing, and a re-run costs one
 * HEAD.
 */
export async function renderCoverStill(
  video: CoverRenderVideo,
  deps: CoverRenderDeps,
): Promise<string> {
  if (typeof video.coverFrameMs !== "number" || video.coverFrameMs < 0) {
    throw new Error(`video ${video.id} has no cover frame to render`);
  }
  const crop = parseCoverCrop(video.coverCrop) ?? NO_CROP;
  const key = renderedCoverStoragePath(
    video.userId,
    video.id,
    video.coverFrameMs,
    crop,
  );
  if (await deps.objectExists(key)) return key;
  await renderCroppedFrame(video.storagePath, video.coverFrameMs, crop, key, deps);
  return key;
}

async function renderCroppedFrame(
  storagePath: string,
  frameMs: number,
  crop: CoverCrop,
  key: string,
  deps: CoverRenderDeps,
): Promise<void> {
  const dir = await deps.makeTempDir();
  try {
    const url = deps.joinPath(dir, "source");
    await deps.downloadSource(storagePath, url);
    const probe = parseFilmstripProbe(await deps.probe(url));
    if (probe.width === null || probe.height === null) {
      throw new Error("no video stream");
    }
    const rect = coverCropRect(probe.width, probe.height, crop);

    const outputPath = deps.joinPath(dir, "cover.jpg");
    await deps.runFfmpeg(
      buildCoverCropArgs({ url, atMs: frameMs, rect, outputPath }),
    );
    await deps.uploadLocalFile(key, outputPath, "image/jpeg");
  } finally {
    await deps.removeTempDir(dir).catch(() => {});
  }
}
