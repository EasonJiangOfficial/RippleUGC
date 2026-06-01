/**
 * Durable thumbnail mirroring for inspiration content.
 *
 * Instagram/TikTok CDN thumbnail URLs are SIGNED and EXPIRE within hours. The
 * `/api/proxy/thumbnail` route intentionally does NOT re-sign them — when the
 * upstream signed URL 4xxs it surfaces a 410 and the UI swaps to a placeholder.
 * That means the ONLY way a stored example-video thumbnail stays renderable for
 * the long term is to mirror the bytes into our own durable storage (S3 behind
 * the `media.rippleugc.com` CDN) at fetch/discovery time.
 *
 * This helper centralises that mirror so every producer of
 * `TrendingFormatExampleVideo` rows (the example-video worker AND the
 * format-discovery worker) stores a durable URL instead of an ephemeral signed
 * CDN URL. Best-effort: a mirror failure returns the original URL rather than
 * throwing, so the surrounding job never blocks on storage hiccups.
 *
 * Lives in `lib/` (not `worker/`) so it is import-safe from shared modules; it
 * only performs network + storage I/O when actually invoked, so importing it
 * never pulls side effects into the Next.js bundle.
 */
import { uploadBuffer, getPublicUrl } from "@/lib/storage";

/** Max thumbnail we'll mirror — IG/TikTok covers are well under this. */
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;

/**
 * Download a thumbnail and mirror it to durable storage under
 * `inspiration/example-videos/<key>.<ext>`, returning the durable public URL.
 *
 * Returns the original `thumbnailUrl` unchanged on ANY failure (network error,
 * non-OK response, empty/oversized body, storage error) so the caller can
 * still persist a best-effort URL. Returns `null` only when the input is null.
 *
 * @param key   Stable storage key segment (e.g. the example-video row id, or a
 *              platform-scoped video id for pre-insert mirroring).
 * @param thumbnailUrl Raw (often signed/expiring) CDN thumbnail URL.
 */
export async function mirrorThumbnailToStorage(
  key: string,
  thumbnailUrl: string | null,
): Promise<string | null> {
  if (!thumbnailUrl) return null;
  try {
    const res = await fetch(thumbnailUrl, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; RippleUGC/1.0)" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return thumbnailUrl;
    const contentType = res.headers.get("content-type") ?? "image/jpeg";
    // Defence-in-depth: only mirror actual images.
    if (!contentType.toLowerCase().startsWith("image/")) return thumbnailUrl;
    const ext = contentType.includes("png") ? "png" : "jpg";
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length === 0 || buffer.length > MAX_THUMBNAIL_BYTES) {
      return thumbnailUrl;
    }
    const path = `inspiration/example-videos/${key}.${ext}`;
    await uploadBuffer(path, buffer, contentType);
    return getPublicUrl(path);
  } catch (err) {
    console.warn(
      `[thumbnail-mirror] mirror failed for ${key}:`,
      err instanceof Error ? err.message : String(err),
    );
    return thumbnailUrl;
  }
}
