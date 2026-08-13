/**
 * The video upload caps, in ONE place.
 *
 * There are now two ways for a browser to get bytes into the videos bucket:
 * `POST /api/videos/presign` (single PUT, small files) and
 * `POST /api/videos/multipart/create` (concurrent multipart, large files).
 * Both are equally reachable by any authenticated client, so both must enforce
 * exactly the same limits — an alternate upload route with a laxer cap, or one
 * that forgot the plan gate, is a real abuse hole, not a cosmetic
 * inconsistency.
 *
 * These constants were previously private to the presign route. They live here
 * so the two routes cannot drift: changing the cap in one place changes it for
 * every upload path at once.
 */

/** Container formats the uploader accepts. */
export const ALLOWED_VIDEO_MIME = [
  "video/mp4",
  "video/quicktime",
  "video/x-msvideo",
  "video/webm",
] as const;

/** Hard ceiling on a single uploaded video: 500 MB. */
export const MAX_VIDEO_SIZE_BYTES = 500 * 1024 * 1024;

/** Human-readable form of the cap, for error copy. */
export const MAX_VIDEO_SIZE_LABEL = "500 MB";

export function isAllowedVideoMime(contentType: string): boolean {
  return (ALLOWED_VIDEO_MIME as readonly string[]).includes(contentType);
}
