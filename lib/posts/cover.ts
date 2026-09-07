/**
 * The creator's chosen video cover — one resolver, one path builder.
 *
 * `Video.coverImagePath` / `Video.coverFrameMs` are mutually exclusive and both
 * default to null. Null/null means NO cover, and that must keep meaning "send
 * the platform nothing and let it pick its own frame" — it is exactly today's
 * behaviour and the only honest default. `Video.thumbnailPath` is deliberately
 * NOT consulted here: that is our in-app card image, auto-captured from the
 * player, and turning it into a published cover would silently change what
 * every existing post looks like on the platform.
 */
import { getPublicUrlSafe } from "@/lib/media/safe-url";
import type { MediaCover } from "@/lib/providers/types";

export interface VideoCoverColumns {
  coverImagePath: string | null;
  coverFrameMs: number | null;
}

/**
 * The bucket key for an uploaded cover. Built from the SERVER's own ids and
 * never from a request — no route accepts a cover key, so there is no key to
 * validate at a trust boundary. Keep it that way.
 */
export function coverStoragePath(userId: string, videoId: string): string {
  return `covers/${userId}/${videoId}.jpg`;
}

/**
 * Where the UNCROPPED upload is kept.
 *
 * `coverStoragePath` holds the bytes we publish, which for a zoomed cover are
 * a crop. Re-opening the picker must re-crop the ORIGINAL, or adjusting the
 * zoom a second time would crop the crop and eat the picture one save at a
 * time. Same rule as every other key here: minted from the server's own ids,
 * never from a request.
 */
export function coverSourceStoragePath(userId: string, videoId: string): string {
  return `covers/${userId}/${videoId}.src`;
}

/** Largest cover image we accept. Platform covers are a single still. */
export const MAX_COVER_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_COVER_IMAGE_LABEL = "5 MB";

const ALLOWED_COVER_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export function isAllowedCoverMime(mime: string): boolean {
  return ALLOWED_COVER_MIME.has(mime.split(";")[0].trim().toLowerCase());
}

/**
 * Does this video carry a creator-chosen cover at all?
 *
 * The same null/null test {@link resolveVideoCover} makes, named so callers
 * that need the QUESTION rather than the answer can ask it without inventing
 * their own predicate. The boosted-rail Sheet writer uses it to decide between
 * a `cover_url` link and an EMPTY cell — and an empty cell means "no cover,
 * the platform picks its own frame", which is why this must not be confused
 * with `resolveVideoCover` returning undefined for a MISCONFIGURED bucket.
 */
export function hasVideoCover(
  video: VideoCoverColumns | null | undefined,
): boolean {
  if (!video) return false;
  if (video.coverImagePath) return true;
  return typeof video.coverFrameMs === "number" && video.coverFrameMs >= 0;
}

export function resolveVideoCover(
  video: VideoCoverColumns | null | undefined,
): MediaCover | undefined {
  if (!video) return undefined;
  if (video.coverImagePath) {
    // A key that cannot be turned into a public URL (misconfigured bucket) is
    // NOT an error worth failing a publish over — fall back to no cover, which
    // is the pre-feature behaviour.
    const imageUrl = getPublicUrlSafe(video.coverImagePath);
    return imageUrl ? { imageUrl } : undefined;
  }
  if (typeof video.coverFrameMs === "number" && video.coverFrameMs >= 0) {
    return { frameMs: video.coverFrameMs };
  }
  return undefined;
}
