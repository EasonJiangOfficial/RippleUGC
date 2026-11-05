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
// The TikTok mirror used to reach `lib/inspiration/tiktok-video-source.ts`
// (a yt-dlp subprocess) via a lazy `await import()` specifically so that
// module's `child_process` usage never entered the Next.js app bundle. That
// module was DELETED 2026-07-25 (owner ruling: no TikTok code path may touch
// yt-dlp/a proxy any more) — TikTok now resolves via this plain HTTP call
// instead, which is already imported directly into the app today
// (app/api/admin/inspiration/route.ts), so no lazy-import boundary is needed.
import { resolveTikTokPlayableUrl } from "@/lib/scrape/tiktok-inspiration";
import type { TikTokApi23Tier } from "@/lib/scrape/tiktok-api23-budget";

/**
 * Which table a mirrored row lives in. Mirrors the play route's `source`.
 *
 * `PLATFORM_POST` is a member's own post (`PlatformPost`), mirrored for the
 * coach slideout (lib/org/post-playback.ts). Owner, 2026-10-25: "Yes, fetch
 * and save (Recommended)" — then only the first time a coach opened it.
 *
 * Owner, 2026-11-04, verbatim: "also the videso never load for when I hit on
 * the vids, if theyre scraped why are they not automatically downloaded".
 * That REPLACES the opened-only rule: member videos are now ALSO warmed ahead
 * of the click by the `member-video-warm` cron
 * (lib/inspiration/member-video-warm.ts), so every source here is warmable.
 * PlatformPost has no `videoMirrorWarmAttemptedAt` column, so a WARM failure
 * on it writes nothing to the row (see {@link recordVideoMirrorOutcome}); the
 * warm retry cooldown lives in Redis, where the click path never reads it.
 */
export type VideoMirrorSource =
  | "TREND_VIDEO"
  | "PUBLIC_CREATOR_VIDEO"
  | "TRENDING_FORMAT_EXAMPLE"
  | "PLATFORM_POST";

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
 * How many times ONE mirror job will ask tiktok-api23 to resolve a play
 * address before giving up — and why this is 5 rather than 1.
 *
 * ## The measurement that set these numbers (2026-07-26, live production URLs)
 *
 * `/api/download/video` does NOT answer deterministically per post. Against 15
 * distinct unmirrored production TikTok postUrls (49 calls total, raw axios,
 * read-only):
 *
 *   - a SUCCESS is HTTP 200 with a `play` field, and takes ~3.4–3.9 s;
 *   - a FAILURE is HTTP **204 with a zero-length body** — no `play` field —
 *     and comes back in ~0.38–1.0 s (median ~0.43 s);
 *   - per-CALL success was 12/49 ≈ **24–31%**, and failures are close to
 *     INDEPENDENT between calls rather than a property of the post.
 *
 * The independence is the load-bearing part, and it was measured directly: a
 * tight in-process loop (1.5 s between calls) cleared a 204 on **4 of 4** URLs
 * within 2–4 calls, in 5.5–10.0 s of wall time. A separate run at a 250 ms gap
 * cleared only 3 of 5 and left two URLs failing 6 times straight, so the gap is
 * not free — sub-second retries land inside the same provider-side "cold"
 * window and correlate. ~1.2 s is the cheapest gap that still decorrelates.
 *
 * ## Why this belongs here and not in the BullMQ retry
 *
 * Before this loop existed, a 204 failed the whole job in ~0.5 s and the job's
 * `attempts: 2` / fixed 10 s backoff meant the user watched "Preparing this
 * video…" for TEN SECONDS while nothing at all was running, for a retry that
 * only ever got ONE more call (~31%). Production bore that out: 15 of 22 TikTok
 * jobs needed the retry, and 7 of 22 (32%) still exhausted both attempts and
 * then locked the row out for a full 24 h via {@link MIRROR_FAILURE_COOLDOWN_MS}.
 *
 * Five in-process calls cost ~5×0.43 s + 4×1.2 s ≈ 6.9 s worst case — LESS than
 * the single 10 s backoff they replace — and take per-job resolve success from
 * ~31% to ~1−0.69⁵ ≈ **84%**, or ~97% once the job-level retry is counted.
 *
 * Do NOT "simplify" this back to a single call: the 204 is the dominant
 * failure in the `WORKER_JOB_FAILED` alert
 * (`fetch-failed (rapidapi download-endpoint resolve failed)`), and one call is
 * a coin flip weighted against us.
 */
export const TIKTOK_RESOLVE_ATTEMPTS = 5;

/**
 * Attempts the TRANSCRIPT path gets, deliberately fewer than playback's five.
 *
 * ## Why retries must consume budget, and why transcripts get fewer
 *
 * Every attempt is a real billed call: the provider decrements
 * `x-ratelimit-download-endpoints-remaining` per REQUEST, not per resolved
 * video. Exempting retries from the gate would be the gate lying to itself,
 * so `resolveTikTokPlayableUrl` charges each attempt. That makes the loop
 * length a direct multiplier on quota burn against a period budget of only
 * 500 (see lib/scrape/tiktok-download-budget.ts).
 *
 * At five attempts one pasted TikTok is worth up to 1% of the whole period,
 * so five links pasted into one Ask question can be 5%. Playback keeps five
 * because a user is staring at a video that will not play and there is no
 * second chance: the row locks out for {@link MIRROR_FAILURE_COOLDOWN_MS}
 * after the job's own retries. A transcript has neither property — nobody is
 * watching, and the link can simply be asked about again later at zero user
 * cost. Two attempts take a single-call ~31% to ~52% for 0.4% of the period
 * instead of 1%, which is the right trade for the tier that is refused first
 * anyway.
 */
export const TIKTOK_TRANSCRIPT_RESOLVE_ATTEMPTS = 2;

/**
 * Gap between in-process resolve attempts. See
 * {@link TIKTOK_RESOLVE_ATTEMPTS} — 250 ms was measured to correlate with the
 * previous failure, ~1.2–1.5 s was not.
 */
export const TIKTOK_RESOLVE_RETRY_DELAY_MS = 1_200;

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

/**
 * How long a FAILED speculative warm attempt suppresses further warm attempts
 * for the same row.
 *
 * Longer than the live cooldown (24h) on purpose. The live cooldown is tuned
 * for a human who is standing there and may well try again; this one is tuned
 * for spend. A row that failed a warm pass has already cost ~3.2 metered
 * RapidAPI calls for nothing, nobody is waiting on it, and the dominant
 * permanent causes (deleted post, geo-blocked media, region-locked CDN) do not
 * heal in a day. Re-testing it once a week is ample, and it keeps a
 * re-run of the backfill from spending its whole budget re-failing the same
 * doomed rows — which is what "resumable" has to mean in a metered system.
 */
export const WARM_MIRROR_FAILURE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

/** A row's mirror state as the WARM selector reads it — both cooldowns. */
export interface WarmVideoMirrorState extends VideoMirrorState {
  readonly videoMirrorWarmAttemptedAt: Date | null;
}

/**
 * Should a SPECULATIVE (pre-play) mirror be enqueued for this row?
 *
 * Strictly more conservative than {@link shouldEnqueueVideoMirror}: it honours
 * BOTH cooldowns, because warm work must never re-spend a metered resolve on a
 * row that just failed for either reason. The reverse is deliberately NOT
 * true — `shouldEnqueueVideoMirror` ignores `videoMirrorWarmAttemptedAt`
 * entirely, so a warm failure can never make a row less playable than it
 * already was. See PublicCreatorVideo.videoMirrorWarmAttemptedAt's schema
 * comment for why that asymmetry is the load-bearing safety property of this
 * whole feature.
 *
 * Pure — no I/O — so an ingest hook can filter a batch for free. It is the
 * SECOND of three de-dup layers: the deterministic BullMQ jobId collapses
 * bursts, this predicate filters at enqueue time, and the warm worker re-reads
 * the row at run time (a warm job may sit queued for hours, so only the worker
 * can rule out a video that got mirrored in the meantime).
 */
export function shouldWarmMirror(
  row: WarmVideoMirrorState,
  now: number = Date.now(),
): boolean {
  if (!shouldEnqueueVideoMirror(row, now)) return false;
  if (!row.videoMirrorWarmAttemptedAt) return true;
  return (
    now - row.videoMirrorWarmAttemptedAt.getTime() >=
    WARM_MIRROR_FAILURE_COOLDOWN_MS
  );
}

/**
 * Why a mirror attempt did not produce an object.
 *
 * One union across BOTH byte sources rather than a parallel TikTok type: the
 * worker, the row bookkeeping and the alerting all speak this vocabulary, and
 * a second enum would mean every one of them needs a second code path. As of
 * 2026-07-25, BOTH Instagram and TikTok mirror via the exact same
 * {@link mirrorVideoToStorage} direct-fetch function (TikTok resolves its
 * source url via RapidAPI first — see {@link mirrorTikTokVideoToStorage} —
 * then hands it to the same function), so there is no longer a second,
 * yt-dlp-flavored block of reasons: a TikTok mirror can fail for exactly the
 * same set of reasons an Instagram one can, plus `missing-source` below.
 */
export type VideoMirrorFailureReason =
  | "url-off-allowlist"
  | "upstream-error"
  | "non-video-content-type"
  | "empty-body"
  | "too-large"
  | "fetch-failed"
  | "upload-failed"
  /**
   * The job carried no USABLE source for its strategy — an absent/malformed
   * `sourceUrl` (direct-fetch), or a `pageUrl` that isn't an https
   * tiktok.com url we're willing to hand to RapidAPI's resolve endpoint (see
   * {@link isMirrorableTikTokPageUrl}). Terminal: a malformed payload cannot
   * become well-formed on attempt 2.
   */
  | "missing-source";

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

// ─── TikTok (RapidAPI direct-fetch) mirror ─────────────────────────────────

/**
 * True when `url` is a TikTok post page URL we are willing to hand to
 * RapidAPI's resolve endpoint as an extraction target.
 *
 * The TikTok counterpart of {@link isMirrorableSourceUrl}, and deliberately
 * NOT the same allowlist: that one gates a URL we intend to `fetch()`
 * directly and is keyed on the thumbnail/video CDN hosts, whereas this gates
 * a page URL we intend to hand to a third-party resolver (tiktok-api23) as a
 * `url` query param. Without a host gate, a tampered or replayed job payload
 * could get RapidAPI to resolve and return media for an arbitrary attacker-
 * chosen tiktok.com-hosted page rather than the one this row actually is.
 *
 * `https:` only (no `http:`, unlike the Instagram allowlist): every real TikTok
 * post url is https, so accepting plaintext would only ever widen the hole.
 */
export function isMirrorableTikTokPageUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return host === "tiktok.com" || host.endsWith(".tiktok.com");
}

export interface MirrorTikTokVideoDeps {
  /**
   * Injectable RapidAPI resolve, so tests never call RapidAPI. Defaults to
   * {@link resolveTikTokPlayableUrl} from lib/scrape/tiktok-inspiration.ts.
   */
  readonly resolve?: (
    postUrl: string,
    apiKey: string,
    tier?: TikTokApi23Tier,
  ) => Promise<{ url: string; contentType: string } | null>;
  /**
   * Injectable direct-fetch-and-upload, so tests never touch the network or
   * S3. Defaults to {@link mirrorVideoToStorage} (the SAME function Instagram
   * uses).
   */
  readonly mirrorDirect?: (
    source: VideoMirrorSource,
    id: string,
    sourceUrl: string,
  ) => Promise<VideoMirrorResult>;
  /** Injectable delay, so the retry loop runs instantly under test. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly logger?: { warn: (msg: string) => void; log: (msg: string) => void };
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Mirror one TikTok post's video bytes to S3 under the SAME deterministic key
 * scheme the Instagram mirror uses.
 *
 * ONE strategy, no fallback: resolve a directly-fetchable url via
 * tiktok-api23's `/api/download/video` endpoint (see
 * lib/scrape/tiktok-inspiration.ts#resolveTikTokPlayableUrl for the empirical
 * proof — 2026-07-25, real MP4 bytes, `ftyp` magic verified, zero special
 * headers, from a residential IP with no proxy), then hand the resolved URL
 * to the exact same generic direct-fetch mirror Instagram uses.
 * `v16m.tiktokcdn-us.com` (the host this endpoint resolves to) is already on
 * `THUMBNAIL_HOST_ALLOWLIST`, so {@link mirrorVideoToStorage}'s existing host
 * check passes it through unchanged — a TikTok mirror is indistinguishable
 * from an Instagram one downstream, sharing {@link videoMirrorObjectKey} and
 * `uploadBuffer` via that reuse.
 *
 * There used to be a yt-dlp-subprocess fallback rung here. It is GONE —
 * owner ruling 2026-07-25: "for tiktok scraping I dont need the backup with
 * the proxy get rid it if for all cases and just use rapidapi." No TikTok
 * code path in THIS module depends on yt-dlp or
 * `SCRAPE_PROXY_URL`/`SCRAPE_PROXY_URLS` any more (see
 * lib/scrape/fetch-single-video.ts's module doc for the other half of that
 * cleanup).
 *
 * ⚠️ CORRECTION (2026-08-21): this used to claim NO TikTok code path anywhere
 * still depended on yt-dlp. The purge missed
 * `lib/transcription.ts#downloadViaYtDlp` and every TikTok transcript failed
 * in production as a result. That file now resolves TikTok bytes through
 * {@link resolveTikTokPlayableUrl} exactly like this module does, keeping
 * yt-dlp only as a last rung for Instagram/YouTube. A RapidAPI failure is now a genuine, honest, terminal-for-this-
 * attempt failure — see {@link isTerminalMirrorFailure} and the play route's
 * `tiktok-mirror-failed` copy, which no longer implies a second engine is
 * about to be tried.
 *
 * `pageUrl` is RE-VALIDATED here even though the enqueuing route already
 * checked it, for exactly the reason {@link mirrorVideoToStorage} re-checks
 * `sourceUrl`: the value crosses a Redis job payload in between, so
 * re-checking at the point of use is cheap defense-in-depth against anything
 * that could tamper with or replay a job.
 *
 * Never throws. The caller decides what a given failure means for retries; see
 * {@link runVideoMirrorJob}.
 */
export async function mirrorTikTokVideoToStorage(
  source: VideoMirrorSource,
  id: string,
  pageUrl: string,
  deps: MirrorTikTokVideoDeps = {},
  /**
   * Which daily-budget tier the resolve calls below spend against.
   *
   * DEFAULTS TO `"interactive"`, which both preserves the pre-existing
   * behaviour exactly and matches `resolveTikTokPlayableUrl`'s own default —
   * but note that the default is now the *explicit* choice of a live play
   * rather than an accident of nobody passing an argument. Before this
   * parameter existed the call below was `resolve(pageUrl, apiKey)` with no
   * tier at all, which meant EVERY mirror job billed the interactive
   * 6,000/day ceiling and was invisible to the 80% bulk reserve. Warm work
   * passes `"warm"` and is cut off at 45% of the daily limit, so speculative
   * mirroring physically cannot eat the headroom that protects live scraping.
   */
  tier: TikTokApi23Tier = "interactive",
): Promise<VideoMirrorResult> {
  const logger = deps.logger ?? CONSOLE_LOGGER;
  const resolve = deps.resolve ?? resolveTikTokPlayableUrl;
  const mirrorDirect = deps.mirrorDirect ?? mirrorVideoToStorage;
  const sleep = deps.sleep ?? realSleep;

  if (!isMirrorableTikTokPageUrl(pageUrl)) {
    // Fail CLOSED, and terminally: nothing about a payload carrying a
    // non-TikTok url gets better on attempt 2, and `missing-source` is already
    // the vocabulary for "this job is malformed" (see isTerminalMirrorFailure).
    // Logged loudly because the enqueuing route applies the same gate — a hit
    // here means a job was tampered with, replayed, or predates the gate.
    logger.warn(
      `[video-mirror] refusing to resolve for ${source}/${id}: pageUrl is not an https tiktok.com url`,
    );
    return {
      status: "failed",
      reason: "missing-source",
      detail: "pageUrl is not an https tiktok.com url",
    };
  }

  const apiKey = process.env.RAPIDAPI_KEY;
  if (!apiKey) {
    logger.warn(`[video-mirror] no RAPIDAPI_KEY configured — cannot mirror ${source}/${id}`);
    return { status: "failed", reason: "fetch-failed", detail: "no RAPIDAPI_KEY configured" };
  }

  // Retry the resolve IN-PROCESS rather than letting a 204 fail the whole job
  // and burn the queue's fixed backoff. See TIKTOK_RESOLVE_ATTEMPTS for the
  // measurements: the 204 is a transient, near-independent per-call outcome, so
  // N cheap calls beat one call plus a 10 s wait by a wide margin.
  let resolved: { url: string; contentType: string } | null = null;
  let attemptsSpent = 0;
  for (let attempt = 1; attempt <= TIKTOK_RESOLVE_ATTEMPTS; attempt++) {
    attemptsSpent = attempt;
    resolved = await resolve(pageUrl, apiKey, tier);
    if (resolved) break;
    logger.warn(
      `[video-mirror] RapidAPI resolve attempt ${attempt}/${TIKTOK_RESOLVE_ATTEMPTS} failed for ${source}/${id}`,
    );
    if (attempt < TIKTOK_RESOLVE_ATTEMPTS) {
      await sleep(TIKTOK_RESOLVE_RETRY_DELAY_MS);
    }
  }

  if (!resolved) {
    logger.warn(
      `[video-mirror] RapidAPI resolve failed for ${source}/${id} after ${attemptsSpent} attempts`,
    );
    return {
      status: "failed",
      reason: "fetch-failed",
      // Attempt count is carried into the failure detail (and therefore into
      // the WORKER_JOB_FAILED alert context) so the alert distinguishes "one
      // unlucky call" from "the endpoint is genuinely down for this post" —
      // previously every resolve failure collapsed to one opaque string.
      detail: `rapidapi download-endpoint resolve failed after ${attemptsSpent} attempts`,
    };
  }

  if (attemptsSpent > 1) {
    logger.log(
      `[video-mirror] RapidAPI resolve for ${source}/${id} succeeded on attempt ${attemptsSpent}`,
    );
  }

  const result = await mirrorDirect(source, id, resolved.url);
  if (result.status === "mirrored") {
    logger.log(
      `[video-mirror] mirrored ${source}/${id} → ${result.key} (${result.bytes} bytes, via RapidAPI direct-fetch, no proxy)`,
    );
  } else {
    logger.warn(
      `[video-mirror] direct-fetch mirror failed (${result.reason}) for ${source}/${id}`,
    );
  }
  return result;
}

// ─── Outcome bookkeeping (worker-side, but kept here so it is testable) ──────

/** The four mirrorable tables, as a Prisma-shaped structural seam. */
export interface VideoMirrorDb {
  trendVideo: { update: (args: unknown) => Promise<unknown> };
  publicCreatorVideo: { update: (args: unknown) => Promise<unknown> };
  trendingFormatExampleVideo: { update: (args: unknown) => Promise<unknown> };
  /** A member's own post, mirrored for the coach slideout (on a click, or warmed ahead of it). */
  platformPost: { update: (args: unknown) => Promise<unknown> };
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
  outcome:
    | { status: "mirrored"; key: string }
    /**
     * `warm: true` routes the stamp to `videoMirrorWarmAttemptedAt` INSTEAD of
     * `videoMirrorAttemptedAt` — never both. This is the one line that stops a
     * speculative failure from turning a merely-cold row into a 24h dead end
     * for a real user; see the schema comment on
     * PublicCreatorVideo.videoMirrorWarmAttemptedAt for the full argument and
     * the ~90–225-row blast radius it avoids on a single backfill pass.
     */
    | { status: "failed"; warm?: boolean },
  db: VideoMirrorDb,
  now: Date = new Date(),
): Promise<void> {
  // A WARM failure on PLATFORM_POST writes NOTHING. PlatformPost has no warm
  // column, and its one cooldown column, `videoMirrorAttemptedAt`, is the coach
  // click path's 24h lockout ("tiktok-mirror-failed" /
  // "instagram-mirror-failed"). Stamping it from a speculative job would turn a
  // merely-cold member video into a dead end for the coach who clicks it next.
  // The member-video warm cron keeps its own 24h retry cooldown in Redis
  // instead (lib/inspiration/member-video-warm.ts#memberVideoWarmClaimKey).
  if (outcome.status === "failed" && outcome.warm && source === "PLATFORM_POST") return;
  const data =
    outcome.status === "mirrored"
      ? { mirroredVideoKey: outcome.key, mirroredVideoAt: now }
      : outcome.warm
        ? { videoMirrorWarmAttemptedAt: now }
        : { videoMirrorAttemptedAt: now };
  const args = { where: { id }, data };
  try {
    // EXHAUSTIVE on purpose. This used to end in a bare `else` that wrote
    // publicCreatorVideo, so adding PLATFORM_POST would have stamped a member
    // post's mirror key onto an inspiration row with the same id (or failed
    // quietly and re-paid on every play). Every source names its table; an
    // unknown value from a forged or future payload writes NOTHING.
    switch (source) {
      case "TREND_VIDEO":
        await db.trendVideo.update(args);
        break;
      case "TRENDING_FORMAT_EXAMPLE":
        await db.trendingFormatExampleVideo.update(args);
        break;
      case "PUBLIC_CREATOR_VIDEO":
        await db.publicCreatorVideo.update(args);
        break;
      case "PLATFORM_POST":
        await db.platformPost.update(args);
        break;
      default: {
        const unknownSource: never = source;
        console.warn(
          `[video-mirror] refusing to record ${outcome.status} for unknown source ${String(unknownSource)}/${id}`,
        );
      }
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
 * Is this failure one that a retry can NEVER fix?
 *
 * Only one qualifies, and it's a statement about the INPUT rather than about
 * the network: `missing-source` — the job payload named a strategy but
 * carried no URL for it (or, for TikTok, a `pageUrl` that isn't a real
 * tiktok.com url). A malformed job cannot become well-formed on attempt 2.
 *
 * Everything else is retryable on purpose — including every RapidAPI
 * resolve/fetch failure on the TikTok side (`fetch-failed`,
 * `upstream-error`, etc.): a transient RapidAPI hiccup, a budget-exhaustion
 * window, or a momentary CDN blip all look identical from here, and there is
 * no positive signal (unlike the old yt-dlp path's probe-based
 * photo/slideshow detection, removed 2026-07-25 along with that module) that
 * would justify calling any of them permanent. Getting this wrong in the
 * pessimistic direction — marking a live video permanently dead over a
 * one-off hiccup — is far more expensive than one wasted retry.
 */
export function isTerminalMirrorFailure(
  reason: VideoMirrorFailureReason,
): boolean {
  return reason === "missing-source";
}

/** The subset of a BullMQ `VideoMirrorJobData` payload this handler reads. */
export interface VideoMirrorJobPayload {
  readonly videoId: string;
  readonly source: VideoMirrorSource;
  readonly sourceUrl?: string;
  readonly pageUrl?: string;
  readonly strategy?: "direct-fetch" | "yt-dlp";
  /** Absent === "interactive" — see lib/queue.ts#VideoMirrorJobData.tier. */
  readonly tier?: TikTokApi23Tier;
  /** Absent === false === a live, user-triggered mirror. */
  readonly warm?: boolean;
}

export interface RunVideoMirrorJobDeps {
  readonly db: VideoMirrorDb;
  /** Injectable so the dispatch is testable without a fetch or a subprocess. */
  readonly mirrorDirect?: (
    source: VideoMirrorSource,
    id: string,
    sourceUrl: string,
  ) => Promise<VideoMirrorResult>;
  readonly mirrorTikTok?: (
    source: VideoMirrorSource,
    id: string,
    pageUrl: string,
    tier?: TikTokApi23Tier,
  ) => Promise<VideoMirrorResult>;
  readonly logger?: { warn: (msg: string) => void; log: (msg: string) => void };
}

export type VideoMirrorJobOutcome =
  | { readonly status: "mirrored"; readonly key: string; readonly bytes: number }
  /** Terminal failure: recorded, and NOT thrown — retrying cannot help. */
  | { readonly status: "skipped"; readonly reason: VideoMirrorFailureReason };

/**
 * The whole body of the mirror worker, minus the BullMQ plumbing.
 *
 * Lives here for the same reason {@link recordVideoMirrorOutcome} does:
 * `worker/video-mirror.ts` cannot be imported by a test, because constructing a
 * `Worker` opens a Redis connection at import time. Keeping the dispatch and the
 * throw/no-throw decision in `lib/` is what makes "a photo post must not burn
 * BullMQ retries" an asserted property instead of a hope.
 *
 * ## Contract with BullMQ
 *
 *   - success            → returns; job completes.
 *   - TERMINAL failure   → stamps the cooldown IMMEDIATELY and returns. No
 *     throw, so no retry and no `WORKER_JOB_FAILED` alert. Today this is only
 *     `missing-source` — a malformed job payload (see
 *     {@link isTerminalMirrorFailure}).
 *   - Every other failure → stamps the cooldown only on the FINAL attempt,
 *     then THROWS, exactly as before this function existed. That preserves
 *     BullMQ's retry for anything that might be transient — a RapidAPI
 *     hiccup, a budget-exhaustion window, a momentary CDN blip — none of
 *     which this layer can distinguish from "never going to work".
 */
export async function runVideoMirrorJob(
  data: VideoMirrorJobPayload,
  attempt: { attemptsMade: number; configuredAttempts?: number },
  deps: RunVideoMirrorJobDeps,
): Promise<VideoMirrorJobOutcome> {
  const logger = deps.logger ?? CONSOLE_LOGGER;
  const { videoId, source } = data;
  // Absent strategy === "direct-fetch": jobs enqueued before the field existed
  // are still in Redis and must keep taking the Instagram path untouched.
  const strategy = data.strategy ?? "direct-fetch";
  // Absent warm === false, for the same backward-compat reason: a job already
  // sitting in Redis when this shipped is by definition a live one.
  const warm = data.warm === true;

  let result: VideoMirrorResult;
  if (strategy === "yt-dlp") {
    if (!data.pageUrl) {
      result = { status: "failed", reason: "missing-source", detail: "no pageUrl" };
    } else {
      // NOT `deps.mirrorTikTok ?? mirrorTikTokVideoToStorage` — the real
      // function's 4th parameter is its DEPS bag and its 5th is the tier, so
      // handing it the tier positionally in slot 4 would silently pass a
      // string where an object is expected: every injectable (resolve,
      // mirrorDirect, sleep) would read as undefined, the tier would be
      // dropped back to its "interactive" default, and the budget threading
      // this whole change exists for would be a no-op that still type-checked
      // at the call site. The adapter keeps the seam's signature honest.
      const run =
        deps.mirrorTikTok ??
        ((s: VideoMirrorSource, i: string, p: string, t?: TikTokApi23Tier) =>
          mirrorTikTokVideoToStorage(s, i, p, {}, t ?? "interactive"));
      result = await run(source, videoId, data.pageUrl, data.tier ?? "interactive");
    }
  } else {
    if (!data.sourceUrl) {
      result = { status: "failed", reason: "missing-source", detail: "no sourceUrl" };
    } else {
      const run = deps.mirrorDirect ?? mirrorVideoToStorage;
      result = await run(source, videoId, data.sourceUrl);
    }
  }

  if (result.status === "mirrored") {
    await recordVideoMirrorOutcome(
      source,
      videoId,
      { status: "mirrored", key: result.key },
      deps.db,
    );
    return { status: "mirrored", key: result.key, bytes: result.bytes };
  }

  if (isTerminalMirrorFailure(result.reason)) {
    // Arm the cooldown NOW rather than waiting for a final attempt that will
    // never come — without this stamp every play would re-enqueue the same
    // doomed job forever. On the warm path this arms the WARM cooldown only,
    // so a malformed warm payload still cannot dead-end a real user's click.
    await recordVideoMirrorOutcome(
      source,
      videoId,
      { status: "failed", warm },
      deps.db,
    );
    logger.log(
      `[video-mirror] ${source}/${videoId} is permanently unmirrorable (${result.reason}) — not retrying`,
    );
    return { status: "skipped", reason: result.reason };
  }

  if (isFinalMirrorAttempt(attempt.attemptsMade, attempt.configuredAttempts)) {
    await recordVideoMirrorOutcome(
      source,
      videoId,
      { status: "failed", warm },
      deps.db,
    );
  }

  throw new Error(
    `video mirror failed for ${source}/${videoId}: ${result.reason}${
      result.detail ? ` (${result.detail})` : ""
    }`,
  );
}

// ─── Warm-job pre-check (the third and final de-dup layer) ──────────────────

/** Read seam for the warm pre-check — the four mirrorable tables. */
export interface VideoMirrorReadDb {
  trendVideo: { findUnique: (args: unknown) => Promise<unknown> };
  publicCreatorVideo: { findUnique: (args: unknown) => Promise<unknown> };
  trendingFormatExampleVideo: { findUnique: (args: unknown) => Promise<unknown> };
  platformPost: { findUnique: (args: unknown) => Promise<unknown> };
}

/** The mirror-state columns the warm pre-check selects. */
const WARM_STATE_SELECT = {
  mirroredVideoKey: true,
  videoMirrorAttemptedAt: true,
  videoMirrorWarmAttemptedAt: true,
} as const;

/**
 * Re-read one row's mirror state. Returns `null` when the row no longer
 * exists (deleted between enqueue and run — entirely possible for a warm job
 * that has been queued for hours).
 */
export async function readWarmMirrorState(
  source: VideoMirrorSource,
  id: string,
  db: VideoMirrorReadDb,
): Promise<WarmVideoMirrorState | null> {
  if (source === "PLATFORM_POST") {
    // No warm column on PlatformPost (its warm cooldown is a Redis key the
    // member-video warm cron holds), so only the live state is read here.
    const row = (await db.platformPost.findUnique({
      where: { id },
      select: { mirroredVideoKey: true, videoMirrorAttemptedAt: true },
    })) as VideoMirrorState | null;
    return row ? { ...row, videoMirrorWarmAttemptedAt: null } : null;
  }
  const args = { where: { id }, select: WARM_STATE_SELECT };
  let table: VideoMirrorReadDb[keyof VideoMirrorReadDb];
  switch (source) {
    case "TREND_VIDEO":
      table = db.trendVideo;
      break;
    case "TRENDING_FORMAT_EXAMPLE":
      table = db.trendingFormatExampleVideo;
      break;
    case "PUBLIC_CREATOR_VIDEO":
      table = db.publicCreatorVideo;
      break;
    default: {
      const unknownSource: never = source;
      throw new Error(`not a warmable mirror source: ${String(unknownSource)}`);
    }
  }
  return (await table.findUnique(args)) as WarmVideoMirrorState | null;
}

export type WarmVideoMirrorJobOutcome =
  | VideoMirrorJobOutcome
  /** The pre-check ruled the job out before spending anything. */
  | { readonly status: "skipped-stale"; readonly reason: "gone" | "not-warmable" }
  /**
   * Today's warm allowance is gone. DISTINCT from `skipped-stale` on purpose:
   * that one means "this row no longer wants warming", whereas this one means
   * "this row still wants warming and we declined to pay for it today". The
   * row is left completely untouched so the next pass picks it straight back
   * up — see {@link runWarmVideoMirrorJob}.
   */
  | { readonly status: "skipped-budget"; readonly reason: "warm-budget-exhausted" };

/** Just the field {@link runWarmVideoMirrorJob} reads off a budget check. */
export interface WarmBudgetVerdict {
  readonly allowed: boolean;
}

export interface RunWarmVideoMirrorJobDeps extends RunVideoMirrorJobDeps {
  /** Injectable read seam — defaults to `deps.db` narrowed to findUnique. */
  readonly readDb: VideoMirrorReadDb;
  /**
   * Injectable warm-budget probe. Defaults to
   * `checkTikTokApi23Budget("warm")`, imported lazily so this module's
   * "importing it performs NO I/O" promise (and the Next.js app's import
   * graph) are unchanged — only a metered warm job on the worker ever loads it.
   */
  readonly checkWarmBudget?: () => Promise<WarmBudgetVerdict>;
}

/**
 * Does this job's strategy spend METERED provider calls?
 *
 * Only the TikTok path does. Instagram (`direct-fetch`) mirrors a CDN url the
 * payload already carries — zero provider calls of any kind — which is why the
 * budget gate below is scoped rather than blanket: refusing free work because
 * a paid budget is gone would throw away the cheapest half of the feature.
 */
function isMeteredMirrorJob(data: VideoMirrorJobPayload): boolean {
  return (data.strategy ?? "direct-fetch") === "yt-dlp";
}

/**
 * The warm worker's body: RE-READ the row, then delegate to
 * {@link runVideoMirrorJob} only if the row still wants warming.
 *
 * ## Why the re-read is not optional
 *
 * The deterministic jobId collapses a burst, and `shouldWarmMirror` filters at
 * enqueue time — but a warm job is enqueued at INGEST and may not reach a
 * worker slot for hours, because the warm queue is deliberately paced (its own
 * limiter, concurrency 2, and a budget tier that cuts it off at 45% of the
 * day). In that gap the video may well have been mirrored already — most
 * obviously by a real user clicking play on it, which is precisely the
 * outcome warming is trying to cause. Without this check the warm job would
 * then re-download bytes we already hold and, for TikTok, re-spend ~3.2
 * metered RapidAPI calls to do it. Neither de-dup layer above can see that:
 * one is a Redis key, the other read the row before the gap.
 *
 * This is also, concretely, what makes the backfill script's "never re-mirror
 * an already-mirrored video" guarantee hold at RUN time rather than only at
 * selection time.
 *
 * ## Why it then checks the BUDGET, and why that check is not optional
 *
 * Hitting the warm ceiling is this tier's DESIGNED steady state, not an
 * incident (lib/scrape/tiktok-api23-budget.ts#WARM_BLOCK_FRACTION says so
 * explicitly, and suppresses the alert for exactly that reason). So whatever
 * happens at the ceiling happens EVERY DAY the cold backlog is bigger than one
 * day's allowance — which is the whole premise of a resumable backfill.
 *
 * Without this gate, what happened there was actively destructive.
 * `resolveTikTokPlayableUrl` returns `null` both for a genuine 204 and for a
 * budget refusal — indistinguishable to its caller — so a budget-blocked job
 * walked the entire {@link TIKTOK_RESOLVE_ATTEMPTS} loop (~4.8 s of a warm slot
 * spent sleeping between five refusals), returned `fetch-failed`, and, because
 * the warm queue runs `attempts: 1` and so attempt 1 IS the final attempt,
 * stamped `videoMirrorWarmAttemptedAt` — a SEVEN-DAY exclusion
 * ({@link WARM_MIRROR_FAILURE_COOLDOWN_MS}) applied to a row nothing had been
 * spent on. The blast radius was the entire deferred tail: every job the
 * backfill queued past today's allowance, plus every trending-head row the
 * ingest hook enqueued after the ceiling was reached, blacklisted for a week
 * without a single metered call. That silently falsified both claims the
 * feature rests on — the script's "re-run tomorrow; the selector resumes
 * itself" and the ingest hook's "re-running is free".
 *
 * Declining EARLY and stamping NOTHING is what makes the daily cap a pause
 * instead of a delete.
 *
 * Ordering is deliberate: the row re-read comes first, so an already-mirrored
 * row short-circuits without so much as a Redis read for a budget number.
 *
 * RESIDUAL, stated honestly: a job that passes this gate and then crosses the
 * ceiling MID-JOB (the counter is incremented per resolve call, and one job
 * makes up to five) still takes the old path and still stamps. That is bounded
 * by the warm pool's concurrency — at most `WARM_MIRROR_CONCURRENCY` rows per
 * ceiling crossing, i.e. ~2 rows a day — and self-heals after the cooldown.
 * Closing it completely would mean changing `resolveTikTokPlayableUrl`'s
 * `null`-means-both return contract, which is shared with the LIVE play path;
 * that is a wider blast radius than the ~2 rows it would buy back.
 */
export async function runWarmVideoMirrorJob(
  data: VideoMirrorJobPayload,
  attempt: { attemptsMade: number; configuredAttempts?: number },
  deps: RunWarmVideoMirrorJobDeps,
  now: number = Date.now(),
): Promise<WarmVideoMirrorJobOutcome> {
  const logger = deps.logger ?? CONSOLE_LOGGER;
  const { videoId, source } = data;

  // An unknown (forged or future) source throws inside the re-read and is
  // skipped below: nothing spent, nothing stamped.
  let state: WarmVideoMirrorState | null;
  try {
    state = await readWarmMirrorState(source, videoId, deps.readDb);
  } catch (err) {
    // A read failure must not fail the job loudly — but it must also not let
    // the job proceed blind and spend money on a row we cannot vouch for.
    // Skipping is free and the row will be re-picked by the next warm pass.
    logger.warn(
      `[video-mirror-warm] state re-read failed for ${source}/${videoId}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return { status: "skipped-stale", reason: "not-warmable" };
  }

  if (!state) {
    logger.log(`[video-mirror-warm] ${source}/${videoId} no longer exists — skipping`);
    return { status: "skipped-stale", reason: "gone" };
  }

  if (!shouldWarmMirror(state, now)) {
    logger.log(
      `[video-mirror-warm] ${source}/${videoId} no longer needs warming (${
        state.mirroredVideoKey ? "already mirrored" : "inside a failure cooldown"
      }) — skipping before spending anything`,
    );
    return { status: "skipped-stale", reason: "not-warmable" };
  }

  // Metered work only — free Instagram direct-fetch warming keeps running when
  // the TikTok allowance is gone. See {@link isMeteredMirrorJob}.
  if (isMeteredMirrorJob(data)) {
    let allowed: boolean;
    try {
      const check = deps.checkWarmBudget
        ? await deps.checkWarmBudget()
        : await defaultWarmBudgetCheck();
      allowed = check.allowed;
    } catch (err) {
      // Match `checkTikTokApi23Budget`'s own fail-open contract: a counter
      // hiccup must not stall warming. The real ceiling is still enforced
      // per-call inside `resolveTikTokPlayableUrl`, and the warm worker's
      // limiter bounds the burst a fail-open window can produce.
      logger.warn(
        `[video-mirror-warm] warm budget check failed for ${source}/${videoId} — proceeding: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      allowed = true;
    }

    if (!allowed) {
      logger.log(
        `[video-mirror-warm] ${source}/${videoId} deferred — today's warm ` +
          "allowance is spent. Nothing stamped; the next pass picks it up.",
      );
      return { status: "skipped-budget", reason: "warm-budget-exhausted" };
    }
  }

  return runVideoMirrorJob(data, attempt, deps);
}

/**
 * The production warm-budget probe. Lazily imported so `lib/inspiration/video-
 * mirror.ts` keeps its "importing performs NO I/O" property and the Next.js
 * app's import graph is untouched — only a metered warm job on the Railway
 * worker ever loads the budget module through this path.
 */
async function defaultWarmBudgetCheck(): Promise<WarmBudgetVerdict> {
  const { checkTikTokApi23Budget } = await import(
    "@/lib/scrape/tiktok-api23-budget"
  );
  return checkTikTokApi23Budget("warm");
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
