/**
 * Shared helpers for detecting which Google Drive files are videos.
 *
 * Why this exists: querying Drive with `mimeType contains 'video/'` is NOT
 * reliable. Drive frequently reports `application/octet-stream` (or another
 * generic type) for perfectly valid videos — common with `.mov`/`.mkv` files
 * and anything uploaded by editors, rclone, or the Drive API. Relying on the
 * mimeType query silently drops those files, so we fetch every file in the
 * folder and decide here using mimeType OR the filename extension.
 */

/**
 * File extensions we treat as video when Drive's reported mimeType is generic
 * or missing. Keep in sync across the batch-import and auto-watch flows.
 */
export const VIDEO_EXTENSIONS =
  /\.(mp4|mov|avi|mkv|webm|wmv|flv|m4v|3gp|3g2|ts|mts|m2ts|mpg|mpeg|ogv)$/i;

/**
 * True when a Drive file looks like a video — either its mimeType starts with
 * `video/` OR its filename has a known video extension. This catches files
 * Drive misreports as `application/octet-stream`.
 */
export function isVideoFile(
  name: string,
  mimeType: string | null | undefined
): boolean {
  if (mimeType && mimeType.toLowerCase().startsWith("video/")) return true;
  return VIDEO_EXTENSIONS.test(name);
}
