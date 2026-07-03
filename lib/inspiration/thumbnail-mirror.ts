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
 * Browser-realistic User-Agent for the ingest-time CDN fetch.
 *
 * ROOT CAUSE this fixes: Instagram's `scontent.cdninstagram.com` (and some
 * TikTok CDN zones) return 403 to bot-looking User-Agents. The mirror used to
 * send `Mozilla/5.0 (compatible; RippleUGC/1.0)`, so the fetch 403'd, this
 * helper fell back to returning the ORIGINAL ephemeral signed URL, and the row
 * was persisted pointing at a CDN URL that expires within hours — blanking the
 * tile forever (the exact symptom: metadata/views populated but thumbnail
 * blank). This is the SAME iPhone Safari UA the self-heal cores
 * (lib/inspiration/heal-thumbnail.ts, lib/platform-posts/thumbnail-heal.ts)
 * already use for their proven CDN fetch, so the ingest mirror now succeeds and
 * the thumbnail becomes durable (media.rippleugc.com) on first ingest.
 */
const CDN_FETCH_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";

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
      headers: { "User-Agent": CDN_FETCH_USER_AGENT },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      // WARN (not silent): mirror failures must be visible in ops logs so a
      // systemic storage/CDN problem is noticed before thumbnails rot. The
      // caller still persists the original URL — this is best-effort.
      console.warn(
        `[thumbnail-mirror] mirror skipped for ${key}: upstream responded ${res.status}`,
      );
      return thumbnailUrl;
    }
    const contentType = res.headers.get("content-type") ?? "image/jpeg";
    // Defence-in-depth: only mirror actual images.
    if (!contentType.toLowerCase().startsWith("image/")) {
      console.warn(
        `[thumbnail-mirror] mirror skipped for ${key}: non-image content-type ${contentType}`,
      );
      return thumbnailUrl;
    }
    const ext = contentType.includes("png") ? "png" : "jpg";
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length === 0 || buffer.length > MAX_THUMBNAIL_BYTES) {
      console.warn(
        `[thumbnail-mirror] mirror skipped for ${key}: body ${buffer.length} bytes (empty or over ${MAX_THUMBNAIL_BYTES})`,
      );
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

/**
 * Mirror ALREADY-FETCHED thumbnail bytes to durable storage, returning the
 * durable public URL (or null on any failure / invalid input). Use this when a
 * caller already downloaded the image (e.g. the /api/thumbnail proxy) so the
 * bytes aren't fetched twice. Mirrors `mirrorThumbnailToStorage`'s key/path
 * convention and validation.
 */
export async function mirrorThumbnailBytes(
  key: string,
  buffer: Buffer,
  contentType: string,
): Promise<string | null> {
  try {
    const ct = (contentType || "").toLowerCase();
    if (!ct.startsWith("image/")) return null;
    if (buffer.length === 0 || buffer.length > MAX_THUMBNAIL_BYTES) return null;
    const ext = ct.includes("png") ? "png" : "jpg";
    const path = `inspiration/example-videos/${key}.${ext}`;
    await uploadBuffer(path, buffer, contentType);
    return getPublicUrl(path);
  } catch (err) {
    console.warn(
      `[thumbnail-mirror] byte-mirror failed for ${key}:`,
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

/**
 * True when `url` is already a durable, non-expiring storage URL — either the
 * Ripple media CDN (`media.rippleugc.com`) or a raw S3 bucket host
 * (`*.amazonaws.com`). These are exactly the hosts `getPublicUrl` can emit, so
 * re-mirroring them would be wasted bandwidth (download → re-upload) and, worse,
 * could corrupt a good URL if the transient S3 read 4xx'd. Used to make the
 * scrape/ingest mirror step idempotent: a row that was already mirrored on a
 * previous run is skipped.
 *
 * Pure string ops — safe to call in hot loops. Returns false for null/empty and
 * for any non-absolute / unparseable URL (those are treated as "needs mirror").
 */
export function isDurableThumbnailUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  // NOTE: this hardcoded `media.rippleugc.com` literal must stay in sync with
  // the CDN host emitted by `getPublicUrl` (driven by process.env.MEDIA_CDN_URL
  // in lib/storage.ts) AND the proxy allowlist in lib/inspiration/thumbnail-proxy.ts.
  // If MEDIA_CDN_URL ever changes, update all three in lockstep — a mismatch
  // would make this guard treat freshly-mirrored URLs as "not durable" and
  // re-download them every run.
  if (host === "media.rippleugc.com") return true;
  // Any S3 bucket host — both virtual-hosted (`<bucket>.s3.<region>.amazonaws.com`)
  // and path-style (`s3.<region>.amazonaws.com`). getPublicUrl only emits the
  // former, but accept both so manually-seeded S3 URLs are also treated durable.
  if (host === "amazonaws.com" || host.endsWith(".amazonaws.com")) return true;
  return false;
}

/**
 * Bounded, best-effort batch mirror. Mirrors many thumbnails with a small
 * concurrency limit so a single creator/niche sync (50+ videos) neither
 * serializes 50 network round-trips nor blasts 50 parallel downloads.
 *
 * For each item:
 *   - if the URL is null or ALREADY durable (see `isDurableThumbnailUrl`),
 *     it is returned unchanged with NO network call (idempotent);
 *   - otherwise `mirrorThumbnailToStorage(key, url)` is invoked, which itself
 *     is best-effort and returns the original URL on any failure.
 *
 * Never throws: each item is additionally wrapped so even an unexpected
 * synchronous/async error in the mirror call falls back to the original URL.
 * Output array is positionally aligned with `items`.
 *
 * @param items   `{ key, url }` pairs. `key` must be a stable, deterministic
 *                storage-key segment (e.g. `creator-<id>-<platformVideoId>`).
 * @param concurrency Max in-flight downloads (default 5).
 */
export async function mirrorThumbnails(
  items: ReadonlyArray<{ key: string; url: string | null }>,
  concurrency = 5,
): Promise<Array<string | null>> {
  const out: Array<string | null> = new Array(items.length);
  const limit = Math.max(1, concurrency);
  let next = 0;

  async function worker(): Promise<void> {
    // Each worker pulls the next unclaimed index until the queue is drained.
    // A simple shared cursor caps in-flight work at `limit` without a library.
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      const { key, url } = items[i];
      if (!url || isDurableThumbnailUrl(url)) {
        out[i] = url;
        continue;
      }
      try {
        out[i] = await mirrorThumbnailToStorage(key, url);
      } catch (err) {
        // mirrorThumbnailToStorage is already best-effort, but belt-and-braces:
        // a mirror failure must NEVER abort the surrounding sync.
        console.warn(
          `[thumbnail-mirror] batch mirror failed for ${key}:`,
          err instanceof Error ? err.message : String(err),
        );
        out[i] = url;
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return out;
}
