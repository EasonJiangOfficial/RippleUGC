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
 * This helper centralises that mirror so EVERY producer of a stored thumbnail
 * — TrendVideo, PublicCreatorVideo, TrendingFormatExampleVideo, and
 * PlatformPost (whose thumbnail lives on `mediaUrl`) — stores a durable URL
 * instead of an ephemeral signed CDN URL. Best-effort: a mirror failure
 * returns the original URL rather than throwing, so the surrounding job never
 * blocks on storage hiccups.
 *
 * WHAT CHANGED, AND WHY IT MATTERS: "best-effort" used to mean "silently
 * indistinguishable from success" — every failure path returned the bare
 * original URL, so callers persisted a doomed Instagram URL believing it was
 * mirrored, and no row anywhere recorded that the mirror never landed. The
 * only way to find those rows was to notice the blank tile in the UI. The
 * helpers now return {@link ThumbnailMirrorResult} (`{ url, durable, reason }`)
 * and callers persist `thumbnailMirroredAt` alongside the URL via
 * {@link thumbnailMirrorFields} / {@link platformPostThumbnailFields}, so a
 * never-mirrored row is findable with a cheap `thumbnailMirroredAt IS NULL`
 * sweep. The best-effort contract itself is UNCHANGED: nothing here throws,
 * and a storage hiccup still cannot abort a 50-video creator sync.
 *
 * Lives in `lib/` (not `worker/`) so it is import-safe from shared modules; it
 * only performs network + storage I/O when actually invoked, so importing it
 * never pulls side effects into the Next.js bundle.
 */
import { uploadBuffer, getPublicUrl } from "@/lib/storage";
import { isDurableStorageHost } from "@/lib/storage-url";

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
 * Why a mirror did NOT produce a durable URL. Distinguishable so an ops sweep
 * (or a log grep) can tell an unhealable row apart from a transient blip:
 *
 *  - `no-url`                 — the producer had no thumbnail at all. Nothing
 *                               was attempted; the row is blank at the source.
 *  - `upstream-not-ok`        — the CDN answered non-2xx (403 = bot-looking UA
 *                               or an already-expired signature; 404 = deleted).
 *  - `non-image-content-type` — the CDN served an error page / HTML, not bytes.
 *  - `invalid-size`           — empty body, or larger than MAX_THUMBNAIL_BYTES.
 *  - `mirror-error`           — network error, timeout, or an S3 upload failure.
 *
 * `upstream-not-ok` and `non-image-content-type` are usually TERMINAL for that
 * URL (the signature is already dead); `mirror-error` is usually transient and
 * worth a re-run.
 */
export type ThumbnailMirrorFailure =
  | "no-url"
  | "upstream-not-ok"
  | "non-image-content-type"
  | "invalid-size"
  | "mirror-error";

/**
 * Outcome of a mirror attempt.
 *
 * The WHOLE POINT of this shape (vs. the bare `string | null` this used to
 * return): a failed mirror used to be indistinguishable from a successful one
 * at the call site, because both returned a usable URL. Callers therefore
 * persisted an expiring Instagram CDN URL as if it were fine, and NOTHING
 * recorded that the row was never actually mirrored — the only way to find
 * those rows later was to spot the blank tile in the UI.
 *
 * `durable` is the load-bearing field: it is true ONLY when `url` points at
 * OUR storage. Persist `thumbnailMirroredAt` from it (see
 * {@link thumbnailMirrorFields}) and a never-mirrored row becomes findable
 * with a cheap index-free sweep instead of a UI bug report.
 */
export interface ThumbnailMirrorResult {
  /**
   * The URL the caller should persist. Durable storage URL when `durable` is
   * true; otherwise the ORIGINAL (usually expiring) CDN URL, so the caller
   * still writes a best-effort value and the tile renders until it expires.
   * Null only when the producer had no thumbnail.
   */
  readonly url: string | null;
  /** True only when `url` is on our own storage and will not expire. */
  readonly durable: boolean;
  /** Set whenever `durable` is false. Absent when durable. */
  readonly reason?: ThumbnailMirrorFailure;
}

/**
 * The "producer had no thumbnail" outcome, as a shared constant. Use it as the
 * fallback when a lookup (e.g. a `Map<id, ThumbnailMirrorResult>`) can miss —
 * writing `?? null` there would silently drop the durability stamp.
 */
export const NO_THUMBNAIL_MIRROR: ThumbnailMirrorResult = {
  url: null,
  durable: false,
  reason: "no-url",
};

/** A durable outcome. Internal ctor so the invariant lives in one place. */
function durableResult(url: string): ThumbnailMirrorResult {
  return { url, durable: true };
}

/** A non-durable outcome carrying the best-effort fallback URL. */
function fallbackResult(
  url: string | null,
  reason: ThumbnailMirrorFailure,
): ThumbnailMirrorResult {
  return { url, durable: false, reason };
}

/**
 * True when `url` is safe to PERSIST into a media column — i.e. it is a
 * parseable ABSOLUTE `http(s)` URL with a hostname.
 *
 * INCIDENT THIS EXISTS FOR (2026-07-18 → 2026-07-25): a misconfigured
 * `MEDIA_CDN_URL` (`lib/storage-url.ts`) made `getPublicUrl` emit
 * `[SENSITIVE]/inspiration/example-videos/<key>.jpg`, and 1,018
 * `PublicCreatorVideo` rows were written with that as their `thumbnailUrl` —
 * AND stamped `thumbnailMirroredAt`, which made every heal and re-mirror sweep
 * consider them healthy and skip them forever. `lib/storage-url.ts` now refuses to
 * produce such a value; this is the independent second gate, because the URL a
 * producer persists is NOT always ours (a non-durable result carries the
 * platform's own CDN URL straight through).
 *
 * Deliberately NOT as strict as `isValidMediaCdnOrigin`: no dotted-host
 * requirement, because this validates a URL we were HANDED (including test and
 * self-hosted hosts), not an origin an operator typed into an env var.
 *
 * Pure string ops — safe in hot loops.
 */
export function isPersistableMediaUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // Relative, scheme-less, or garbage (`[SENSITIVE]/inspiration/x.jpg`).
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  return parsed.hostname.length > 0;
}

/**
 * The single enforcement point behind both `*Fields` helpers: reduce a mirror
 * result to a value that is SAFE to write, and a stamp that CANNOT lie.
 *
 * Two invariants, both learned the hard way:
 *
 *  1. A value that is not a persistable URL is never written. We store `null`
 *     instead of the garbage — null makes the row findable by the existing
 *     "never mirrored" sweep (`thumbnailMirroredAt IS NULL` /
 *     `thumbnailUrl IS NULL`), whereas an unparseable string POISONS that
 *     sweep: it looks like a stored thumbnail to every predicate while being
 *     renderable by nothing.
 *  2. `durable` only survives when there IS a valid URL to be durable ABOUT.
 *     A stamp beside a null or malformed URL is a lie, and it is exactly the
 *     lie that hid 1,018 rows for a week.
 *
 * Loud on refusal: `console.error` (not `warn`) — a malformed URL reaching a
 * write is always a bug or a misconfigured env var, never routine.
 */
function persistableThumbnailWrite(
  result: ThumbnailMirrorResult,
  column: string,
): { url: string | null; durable: boolean } {
  const url = result.url;
  if (url === null || url === undefined) {
    // Invariant 2: `durable: true` with no url would stamp a lie.
    return { url: null, durable: false };
  }
  if (!isPersistableMediaUrl(url)) {
    console.error(
      `[thumbnail-mirror] REFUSING to persist a malformed media url into ` +
        `${column}: ${JSON.stringify(url.slice(0, 120))} is not a parseable ` +
        `absolute http(s) URL. Storing null (and NO thumbnailMirroredAt stamp) ` +
        `so the row stays findable by the never-mirrored sweep instead of ` +
        `poisoning it. This almost always means a media env var — most likely ` +
        `MEDIA_CDN_URL — is misconfigured on this service.`,
    );
    return { url: null, durable: false };
  }
  return { url, durable: result.durable };
}

/**
 * Prisma `data` fragment for the models whose thumbnail lives on
 * `thumbnailUrl` (TrendVideo, PublicCreatorVideo, TrendingFormatExampleVideo).
 *
 * Route every producer's write through this instead of hand-writing
 * `thumbnailUrl: someUrl`: it keeps the URL and its durability stamp in
 * lockstep, so `thumbnailMirroredAt` can never claim a row is mirrored when it
 * isn't. `thumbnailMirroredAt` is nullable and additive — a null means "the
 * durable mirror never landed for the URL currently stored", which is exactly
 * the sweep predicate for finding blank-tile candidates.
 *
 * It is also the enforcement point for "nothing persists a non-URL": a value
 * that does not parse as an absolute http(s) URL is written as `null` with no
 * stamp (see {@link isPersistableMediaUrl}).
 */
export function thumbnailMirrorFields(result: ThumbnailMirrorResult): {
  thumbnailUrl: string | null;
  thumbnailMirroredAt: Date | null;
} {
  const safe = persistableThumbnailWrite(result, "thumbnailUrl");
  return {
    thumbnailUrl: safe.url,
    thumbnailMirroredAt: safe.durable ? new Date() : null,
  };
}

/**
 * Prisma `data` fragment for `PlatformPost`, whose thumbnail lives on
 * `mediaUrl` rather than `thumbnailUrl` (see lib/inspiration/heal-thumbnail.ts
 * — the heal core special-cases exactly this). Same contract as
 * {@link thumbnailMirrorFields}, including the malformed-URL refusal.
 */
export function platformPostThumbnailFields(result: ThumbnailMirrorResult): {
  mediaUrl: string | null;
  thumbnailMirroredAt: Date | null;
} {
  const safe = persistableThumbnailWrite(result, "mediaUrl");
  return {
    mediaUrl: safe.url,
    thumbnailMirroredAt: safe.durable ? new Date() : null,
  };
}

/**
 * Download a thumbnail and mirror it to durable storage under
 * `inspiration/example-videos/<key>.<ext>`.
 *
 * BEST-EFFORT BY CONTRACT — this never throws and never blocks the surrounding
 * job. On ANY failure it returns `{ durable: false }` carrying the ORIGINAL
 * `thumbnailUrl` so the caller can still persist something renderable, plus a
 * `reason` so the failure is attributable rather than silent.
 *
 * @param key   Stable storage key segment (e.g. the example-video row id, or a
 *              platform-scoped video id for pre-insert mirroring).
 * @param thumbnailUrl Raw (often signed/expiring) CDN thumbnail URL.
 */
export async function mirrorThumbnailToStorage(
  key: string,
  thumbnailUrl: string | null,
): Promise<ThumbnailMirrorResult> {
  if (!thumbnailUrl) return fallbackResult(null, "no-url");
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
      return fallbackResult(thumbnailUrl, "upstream-not-ok");
    }
    const contentType = res.headers.get("content-type") ?? "image/jpeg";
    // Defence-in-depth: only mirror actual images.
    if (!contentType.toLowerCase().startsWith("image/")) {
      console.warn(
        `[thumbnail-mirror] mirror skipped for ${key}: non-image content-type ${contentType}`,
      );
      return fallbackResult(thumbnailUrl, "non-image-content-type");
    }
    const ext = contentType.includes("png") ? "png" : "jpg";
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length === 0 || buffer.length > MAX_THUMBNAIL_BYTES) {
      console.warn(
        `[thumbnail-mirror] mirror skipped for ${key}: body ${buffer.length} bytes (empty or over ${MAX_THUMBNAIL_BYTES})`,
      );
      return fallbackResult(thumbnailUrl, "invalid-size");
    }
    const path = `inspiration/example-videos/${key}.${ext}`;
    await uploadBuffer(path, buffer, contentType);
    return durableResult(getPublicUrl(path));
  } catch (err) {
    console.warn(
      `[thumbnail-mirror] mirror failed for ${key}:`,
      err instanceof Error ? err.message : String(err),
    );
    return fallbackResult(thumbnailUrl, "mirror-error");
  }
}

/**
 * Mirror ALREADY-FETCHED thumbnail bytes to durable storage, returning the
 * durable public URL (or null on any failure / invalid input). Use this when a
 * caller already downloaded the image (e.g. the /api/thumbnail proxy) so the
 * bytes aren't fetched twice. Mirrors `mirrorThumbnailToStorage`'s key/path
 * convention and validation.
 *
 * Keeps its `string | null` shape deliberately: a null here is unambiguous
 * (there is no "fall back to the original url" case — the caller already HAS
 * the bytes and its own url), so the richer result type would add nothing.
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
  // The host set (CDN exact-match + any `*.amazonaws.com`) now lives in the
  // dependency-free `@/lib/storage-url`, which is ALSO what the client-safe
  // `lib/inspiration/thumbnail-proxy.ts` and the email card import — so the
  // three guards can no longer drift, and `MEDIA_CDN_HOST` has exactly one
  // definition to update if the CDN host ever changes.
  //
  // NOTE ON SEMANTICS: a bare-bucket URL still counts as DURABLE here, and that
  // is correct for this guard's job — the OBJECT is permanent, so re-mirroring
  // it would be wasted bandwidth (download → re-upload) and could corrupt a
  // good URL if the transient read 4xx'd. Durable does NOT mean "anonymously
  // readable": once the bucket blocks public access a bare-bucket URL must be
  // host-swapped onto the CDN before anything FETCHES it. That is
  // `normalizeStoredMediaUrl`'s job, applied at the read sites.
  return isDurableStorageHost(host);
}

/**
 * Bounded, best-effort batch mirror. Mirrors many thumbnails with a small
 * concurrency limit so a single creator/niche sync (50+ videos) neither
 * serializes 50 network round-trips nor blasts 50 parallel downloads.
 *
 * For each item:
 *   - a null URL yields `{ url: null, durable: false, reason: "no-url" }` with
 *     NO network call;
 *   - an ALREADY durable URL (see `isDurableThumbnailUrl`) yields
 *     `{ url, durable: true }` with NO network call — this short-circuit is
 *     what makes re-runs free;
 *   - otherwise `mirrorThumbnailToStorage(key, url)` is invoked, which itself
 *     is best-effort and reports `durable: false` + a reason on any failure.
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
): Promise<ThumbnailMirrorResult[]> {
  const out: ThumbnailMirrorResult[] = new Array(items.length);
  const limit = Math.max(1, concurrency);
  let next = 0;

  async function worker(): Promise<void> {
    // Each worker pulls the next unclaimed index until the queue is drained.
    // A simple shared cursor caps in-flight work at `limit` without a library.
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      const { key, url } = items[i];
      if (!url) {
        out[i] = fallbackResult(null, "no-url");
        continue;
      }
      // Idempotency short-circuit: an already-mirrored row costs ZERO network
      // calls on a re-run. Removing this turns every sync into a full
      // re-download + re-upload of every thumbnail.
      if (isDurableThumbnailUrl(url)) {
        out[i] = durableResult(url);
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
        out[i] = fallbackResult(url, "mirror-error");
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return out;
}
