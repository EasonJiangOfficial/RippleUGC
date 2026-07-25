/**
 * Lazy, play-triggered mirroring of inspiration video BYTES into our own S3
 * bucket — the durable half of inline playback.
 *
 * ## The problem
 *
 * `TrendVideo.mediaUrl` / `PublicCreatorVideo.mediaUrl` /
 * `TrendingFormatExampleVideo.mediaUrl` hold SIGNED Instagram CDN URLs that
 * expire within hours. A production sample of the 500 most-recent TrendVideo
 * rows (2026-07-24) found `mediaUrl` populated for 100% of Instagram rows and
 * DEAD (403, or DNS failure on a retired CDN host) for every one HEAD-checked.
 * So the free "stored URL still alive?" fast path in
 * `lib/inspiration/media-proxy.ts` nearly always MISSES, and almost every play
 * click fell through to a PAID single-post RapidAPI re-scrape — out of a bulk
 * tier that self-throttles at 1,800 calls/day. Re-watching the same video the
 * next day cost a second call, forever.
 *
 * ## The design: mirror on first play, never in bulk
 *
 * This is deliberately NOT a bulk backfill. The corpus is ~17,289
 * PublicCreatorVideo + ~3,750 TrendVideo rows; downloading all of it would be
 * wrong on cost, bandwidth and storage, and most of it is never watched. So:
 *
 *   - FIRST play: resolve exactly as before and serve playback IMMEDIATELY.
 *     The freshly-resolved (and therefore currently-alive) CDN URL is handed to
 *     a background BullMQ job. The user never waits on the copy.
 *   - The mirror job downloads the bytes on the Railway worker and PUTs them to
 *     S3 under a deterministic key, then records the key on the row.
 *   - EVERY later play: the play route sees `mirroredVideoKey`, presigns a GET
 *     and redirects. Zero RapidAPI cost, no expiry, works forever.
 *
 * If the mirror never succeeds, playback keeps working exactly as it does
 * today — the mirror is strictly a side-effect, never a dependency.
 *
 * ## Why a KEY + presigned GET, not a public URL
 *
 * `lib/inspiration/thumbnail-mirror.ts` (the closest precedent) stores
 * `getPublicUrl()` output. This module deliberately diverges and stores the raw
 * S3 object key instead, because:
 *
 *   - the play route is SESSION-GATED; handing out a permanently-public,
 *     guessable URL to re-hosted third-party video would quietly bypass that
 *     gate and invite hotlinking of content we do not own;
 *   - a presigned GET keeps working even if the bucket is locked to
 *     "no public access" behind CloudFront OAC (which `lib/storage.ts`'s
 *     `getPublicUrl` doc says is the intended end state);
 *   - S3 answers HTTP Range requests on a presigned GET natively, so `<video>`
 *     scrubbing works with no extra code — the same reason the play route
 *     already redirects instead of proxying bytes.
 *
 * ## Boundary
 *
 * Lives in `lib/` (not `worker/`) so both sides can import it: the Next.js app
 * needs the pure key/predicate helpers, the Railway worker needs the download.
 * Importing it performs NO I/O and starts nothing — every network/storage call
 * happens only when a function is actually invoked. Worker code is never
 * imported into the app and vice versa.
 */
import { uploadBuffer, extensionForVideoMime } from "@/lib/storage";
import { isAllowlistedThumbnailHost } from "@/lib/inspiration/thumbnail-proxy";

/** Which table a mirrored row lives in. Mirrors the play route's `source`. */
export type VideoMirrorSource =
  | "TREND_VIDEO"
  | "PUBLIC_CREATOR_VIDEO"
  | "TRENDING_FORMAT_EXAMPLE";

/**
 * Hard cap on the bytes we will accept for one mirrored video: 100 MB.
 *
 * Instagram Reels are capped at 90 seconds and a 1080p reel is typically
 * 3–15 MB, so 100 MB is roughly 10x the realistic p99 — comfortably above any
 * genuine reel while still rejecting an absurd payload (a mis-resolved URL
 * pointing at a long-form file, or a hostile redirect). Enforced TWICE: once
 * against `Content-Length` as a preflight, and again as a running counter over
 * the response stream, because `Content-Length` can be absent or simply lie.
 */
export const MIRROR_MAX_BYTES = 100 * 1024 * 1024;

/**
 * Whole-download timeout. Generous next to a ~10 MB file but bounded, so a
 * stalled CDN socket cannot pin a worker slot indefinitely.
 */
export const MIRROR_FETCH_TIMEOUT_MS = 60_000;

/**
 * How long to wait before retrying a FAILED mirror for the same row.
 *
 * Without this, a permanently-unmirrorable video (deleted post, geo-blocked
 * media, region-locked CDN) would re-enqueue a doomed job on every single play
 * forever. 24h is long enough that the retry cost is negligible and short
 * enough that a transient outage self-heals within a day.
 */
export const MIRROR_FAILURE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * Browser-realistic User-Agent for the CDN byte fetch.
 *
 * NOT cosmetic: `scontent.cdninstagram.com` returns 403 to bot-looking
 * User-Agents. `lib/inspiration/thumbnail-mirror.ts` learned this the hard way
 * (its mirror silently 403'd and persisted expiring URLs instead). This is the
 * same iPhone Safari UA that module and the thumbnail self-heal cores already
 * use successfully, kept byte-identical on purpose.
 */
const CDN_FETCH_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";

/** Storage prefix for every mirrored inspiration video. */
const MIRROR_KEY_PREFIX = "inspiration/videos";

/**
 * Deterministic S3 object key for one mirrored video.
 *
 * Deterministic in (source, id) so a re-mirror overwrites in place rather than
 * accumulating orphans, and so the key can be recomputed from the row alone.
 * `source` is part of the path because cuids are not scoped per table — a
 * TrendVideo and a PublicCreatorVideo could in principle share an id, and
 * without the namespace one would silently overwrite the other's bytes.
 */
export function videoMirrorObjectKey(
  source: VideoMirrorSource,
  id: string,
  contentType?: string | null,
): string {
  const ext = extensionForVideoMime(contentType);
  return `${MIRROR_KEY_PREFIX}/${source}/${id}${ext}`;
}

/** The mirror-state columns every mirrorable row carries. */
export interface VideoMirrorState {
  readonly mirroredVideoKey: string | null;
  readonly videoMirrorAttemptedAt: Date | null;
}

/**
 * Should a play of this row enqueue a background mirror?
 *
 * Pure — no I/O — so the play route can call it on the hot path for free.
 *
 *   - already mirrored            => NO (we're serving from S3; nothing to do)
 *   - never attempted             => YES
 *   - failed inside the cooldown  => NO (don't re-run a doomed download)
 *   - failed before the cooldown  => YES (transient failures self-heal)
 *
 * This is the SECOND of two de-dup layers. The first is the deterministic
 * BullMQ jobId (`lib/queue.ts#videoMirrorJobId`), which collapses a burst of
 * concurrent plays into one job even when every one of them sees exactly the
 * same not-yet-mirrored row — this predicate cannot do that on its own, because
 * ten concurrent requests all read the row before any job has finished.
 */
export function shouldEnqueueVideoMirror(
  row: VideoMirrorState,
  now: number = Date.now(),
): boolean {
  if (row.mirroredVideoKey) return false;
  if (!row.videoMirrorAttemptedAt) return true;
  return now - row.videoMirrorAttemptedAt.getTime() >= MIRROR_FAILURE_COOLDOWN_MS;
}

/** Why a mirror attempt did not produce an object. */
export type VideoMirrorFailureReason =
  | "url-off-allowlist"
  | "upstream-error"
  | "non-video-content-type"
  | "empty-body"
  | "too-large"
  | "fetch-failed"
  | "upload-failed";

export type VideoMirrorResult =
  | { readonly status: "mirrored"; readonly key: string; readonly bytes: number; readonly contentType: string }
  | { readonly status: "failed"; readonly reason: VideoMirrorFailureReason; readonly detail?: string };

export interface MirrorVideoDeps {
  /** Injectable fetch so tests never touch the network. */
  readonly fetchImpl?: typeof fetch;
  /** Injectable S3 PUT so tests never touch the production bucket. */
  readonly upload?: (key: string, body: Buffer, contentType: string) => Promise<void>;
  readonly logger?: { warn: (msg: string) => void; log: (msg: string) => void };
}

const CONSOLE_LOGGER = {
  warn: (m: string) => console.warn(m),
  log: (m: string) => console.log(m),
};

/**
 * Read a response body into a Buffer, aborting the moment it exceeds
 * `MIRROR_MAX_BYTES`.
 *
 * Streams rather than calling `res.arrayBuffer()` so an oversized (or
 * Content-Length-lying) response is cut off mid-flight instead of being fully
 * buffered first — that's the difference between a bounded read and a worker
 * OOM on a hostile payload.
 */
async function readCappedBody(
  res: Response,
): Promise<{ ok: true; buffer: Buffer } | { ok: false; reason: "too-large" | "empty-body" }> {
  const body = res.body;
  if (!body) return { ok: false, reason: "empty-body" };

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MIRROR_MAX_BYTES) {
        // Stop pulling bytes immediately; nothing is ever uploaded.
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too-large" };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }

  if (total === 0) return { ok: false, reason: "empty-body" };
  return { ok: true, buffer: Buffer.concat(chunks, total) };
}

/**
 * Download one video from `sourceUrl` and PUT it to S3 under the deterministic
 * mirror key. Never throws — every failure mode returns a typed `failed`
 * result so the caller decides what to record.
 *
 * ## Why the whole body is buffered before the upload
 *
 * The upload is a SINGLE `PutObjectCommand` issued only after the download has
 * fully succeeded and passed every check. That is what makes "a failed or
 * oversized download never leaves a half-object in the bucket" true by
 * construction rather than by cleanup: on any failure path we simply never call
 * `upload()` at all. A streaming multipart upload would be more memory-frugal
 * but would need explicit abort handling to avoid exactly that half-object, and
 * at a 100 MB ceiling on a long-running Railway worker the buffer is affordable.
 *
 * `sourceUrl` is RE-VALIDATED against the CDN host allowlist here even though
 * the enqueuing route already checked it: the URL crosses a Redis job payload
 * in between, so re-checking at the point of use is cheap defense-in-depth
 * against anything that could tamper with or replay a job.
 */
export async function mirrorVideoToStorage(
  source: VideoMirrorSource,
  id: string,
  sourceUrl: string,
  deps: MirrorVideoDeps = {},
): Promise<VideoMirrorResult> {
  const logger = deps.logger ?? CONSOLE_LOGGER;
  const doFetch = deps.fetchImpl ?? fetch;
  const doUpload =
    deps.upload ?? ((key: string, body: Buffer, ct: string) => uploadBuffer(key, body, ct));

  if (!isMirrorableSourceUrl(sourceUrl)) {
    return { status: "failed", reason: "url-off-allowlist" };
  }

  let res: Response;
  try {
    res = await doFetch(sourceUrl, {
      headers: { "User-Agent": CDN_FETCH_USER_AGENT },
      signal: AbortSignal.timeout(MIRROR_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logger.warn(`[video-mirror] fetch failed for ${source}/${id}: ${detail}`);
    return { status: "failed", reason: "fetch-failed", detail: detail.slice(0, 200) };
  }

  if (!res.ok) {
    logger.warn(`[video-mirror] upstream ${res.status} for ${source}/${id}`);
    return { status: "failed", reason: "upstream-error", detail: String(res.status) };
  }

  // An absent content-type is tolerated (assume mp4, same posture as the
  // thumbnail mirror's image/jpeg default); a PRESENT non-video one is
  // rejected — that is exactly the text/html shape the legacy TikTok
  // postUrl-as-mediaUrl rows would produce.
  const rawContentType = res.headers.get("content-type");
  const contentType = (rawContentType ?? "video/mp4").split(";")[0].trim().toLowerCase();
  if (!contentType.startsWith("video/")) {
    logger.warn(`[video-mirror] non-video content-type ${contentType} for ${source}/${id}`);
    return { status: "failed", reason: "non-video-content-type", detail: contentType };
  }

  // Preflight on the declared length so an obviously-oversized payload is
  // rejected before a single byte is pulled.
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MIRROR_MAX_BYTES) {
    await res.body?.cancel().catch(() => {});
    logger.warn(`[video-mirror] declared ${declared} bytes exceeds cap for ${source}/${id}`);
    return { status: "failed", reason: "too-large", detail: String(declared) };
  }

  const read = await readCappedBody(res);
  if (!read.ok) {
    logger.warn(`[video-mirror] body rejected (${read.reason}) for ${source}/${id}`);
    return { status: "failed", reason: read.reason };
  }

  const key = videoMirrorObjectKey(source, id, contentType);
  try {
    await doUpload(key, read.buffer, contentType);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logger.warn(`[video-mirror] upload failed for ${source}/${id}: ${detail}`);
    return { status: "failed", reason: "upload-failed", detail: detail.slice(0, 200) };
  }

  logger.log(
    `[video-mirror] mirrored ${source}/${id} → ${key} (${read.buffer.length} bytes)`,
  );
  return {
    status: "mirrored",
    key,
    bytes: read.buffer.length,
    contentType,
  };
}

// ─── Outcome bookkeeping (worker-side, but kept here so it is testable) ──────

/** The three mirrorable tables, as a Prisma-shaped structural seam. */
export interface VideoMirrorDb {
  trendVideo: { update: (args: unknown) => Promise<unknown> };
  publicCreatorVideo: { update: (args: unknown) => Promise<unknown> };
  trendingFormatExampleVideo: { update: (args: unknown) => Promise<unknown> };
}

/**
 * Record the result of a mirror attempt on the source row.
 *
 * SUCCESS stamps `mirroredVideoKey` + `mirroredVideoAt`, which is what makes
 * every later play skip the CDN/re-scrape path entirely. FAILURE stamps only
 * `videoMirrorAttemptedAt`, arming the 24h cooldown in
 * {@link shouldEnqueueVideoMirror}.
 *
 * Best-effort by design: a write failure is swallowed. The bytes are already in
 * S3 under a DETERMINISTIC key on the success path, so the worst case is that a
 * later play re-mirrors over the same object — strictly better than failing an
 * otherwise-successful job. Lives in `lib/` (not the worker) purely so the
 * table dispatch is unit-testable; picking the wrong table here would write one
 * video's mirror key onto a different row, which is exactly the kind of silent
 * corruption that deserves a test.
 */
export async function recordVideoMirrorOutcome(
  source: VideoMirrorSource,
  id: string,
  outcome: { status: "mirrored"; key: string } | { status: "failed" },
  db: VideoMirrorDb,
  now: Date = new Date(),
): Promise<void> {
  const data =
    outcome.status === "mirrored"
      ? { mirroredVideoKey: outcome.key, mirroredVideoAt: now }
      : { videoMirrorAttemptedAt: now };
  const args = { where: { id }, data };
  try {
    if (source === "TREND_VIDEO") {
      await db.trendVideo.update(args);
    } else if (source === "TRENDING_FORMAT_EXAMPLE") {
      await db.trendingFormatExampleVideo.update(args);
    } else {
      await db.publicCreatorVideo.update(args);
    }
  } catch (err) {
    console.warn(
      `[video-mirror] failed to record ${outcome.status} for ${source}/${id}:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * Whether this is BullMQ's LAST attempt for the job.
 *
 * The failure cooldown must only be armed once retries are exhausted —
 * stamping it on attempt 1 would make a transient blip look permanent and
 * suppress the retry's own bookkeeping. `attemptsMade` is the count of attempts
 * ALREADY made (0 on the first run), so the current attempt is `attemptsMade+1`.
 */
export function isFinalMirrorAttempt(
  attemptsMade: number,
  configuredAttempts: number | undefined,
): boolean {
  return attemptsMade + 1 >= (configuredAttempts ?? 1);
}

/**
 * True when `url` is an absolute http(s) URL on the CDN host allowlist the
 * thumbnail proxy trusts — the same gate `media-proxy.ts` applies before
 * pointing a `<video>` at a URL. Shared so the enqueue side and the download
 * side cannot drift apart.
 */
export function isMirrorableSourceUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  return isAllowlistedThumbnailHost(parsed.hostname);
}
