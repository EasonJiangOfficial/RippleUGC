/**
 * Shared transcription logic for reference-video rows — PublicCreatorVideo
 * (per-creator scraped video) AND TrendVideo (niche-wide discovered corpus).
 * Both tables carry the same 3 transcription-relevant columns (mediaUrl,
 * postUrl, transcript); `loadReferenceVideoMedia` / `persistTranscript` below
 * dispatch on `ReferenceVideoType` so the read/write pair can never drift
 * onto different tables.
 *
 * Split out of app/api/transcribe/route.ts so the HEAVY path — resolving a
 * pasted-link's direct media URL, downloading the video, and sending it to
 * Groq Whisper — can run on the Railway SCRAPE worker instead of on Vercel
 * serverless (which has no yt-dlp binary, so pasted-link refs with
 * mediaUrl=null always failed).
 *
 * The resolve step is PER-PLATFORM, and the order matters: TikTok goes
 * through RapidAPI tiktok-api23 (see `downloadTikTokViaRapidApi` — yt-dlp
 * cannot reach TikTok from a datacenter IP), Instagram and YouTube keep
 * yt-dlp.
 *
 * The Next.js route keeps only the inline fast path (a working mediaUrl that
 * downloads to real bytes on Vercel) and otherwise enqueues a worker job that
 * calls transcribeFromMedia(videoId, referenceType) here.
 */
import { execFile } from "child_process";
import { mkdtemp, readdir, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { ReferenceVideoType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requestGroqTranscription } from "@/lib/groq-transcription";
import { normalizeStoredMediaUrl } from "@/lib/storage-url";
import {
  findCachedTranscript,
  saveCachedTranscript,
} from "@/lib/inspiration/transcript-lookup";
import { reserveTranscriptionBudget } from "@/lib/transcribe-budget";
import { resolveTikTokPlayableUrl } from "@/lib/scrape/tiktok-inspiration";
import {
  isMirrorableTikTokPageUrl,
  TIKTOK_TRANSCRIPT_RESOLVE_ATTEMPTS,
  TIKTOK_RESOLVE_RETRY_DELAY_MS,
} from "@/lib/inspiration/video-mirror";
import { checkTikTokDownloadBudget } from "@/lib/scrape/tiktok-download-budget";
import { fetchInstagramPostViaRapidApiDetailed } from "@/lib/scrape/instagram-inspiration";
import { fetchNativeCaptionTranscript } from "@/lib/inspiration/native-captions";
import { NOMINAL_ASR_SEC } from "@/lib/inspiration/asr-budget";

/**
 * Browser-like UA so platform CDNs return the actual media bytes rather than
 * a bot-challenge HTML page. Shared by every download in this module.
 */
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/**
 * Hard cap on downloaded media bytes. Guards against (a) a CDN handing back a
 * huge file that would balloon serverless/worker memory and (b) exceeding
 * Groq's upload size limit. 100 MB comfortably covers any short-form vertical
 * video while bounding the worst case. Overridable per-call for testing.
 */
export const MAX_MEDIA_BYTES = 100 * 1024 * 1024; // 100 MB

/**
 * Resolve the direct video download URL from a post URL via the `yt-dlp`
 * binary. Works for TikTok and Instagram public video pages.
 *
 * Honors the same binary-location fallback worker/scrape.ts uses: the worker
 * tries to install yt-dlp to /usr/local/bin and, if that dir isn't writable,
 * falls back to /tmp/yt-dlp (prepending /tmp to PATH). Even with the PATH
 * tweak we try the bare "yt-dlp" name first, then the explicit "/tmp/yt-dlp"
 * path, so resolution still works regardless of how the binary was installed.
 *
 * Returns the first resolved URL, or null when the binary is absent / errors /
 * produces no URL (e.g. on Vercel serverless, which has no yt-dlp at all).
 */
export function resolveVideoUrl(postUrl: string): Promise<string | null> {
  const candidates = ["yt-dlp", "/tmp/yt-dlp"];

  const tryCandidate = (binary: string): Promise<string | null> =>
    new Promise((resolve) => {
      execFile(
        binary,
        ["--get-url", "--no-warnings", "--no-playlist", postUrl],
        { timeout: 30_000 },
        (err, stdout) => {
          if (err || !stdout.trim()) {
            return resolve(null);
          }
          // yt-dlp may return multiple URLs (video + audio); take the first.
          const firstUrl = stdout.trim().split("\n")[0];
          resolve(firstUrl || null);
        },
      );
    });

  return candidates.reduce<Promise<string | null>>(
    (acc, binary) =>
      acc.then((resolved) => (resolved ? resolved : tryCandidate(binary))),
    Promise.resolve<string | null>(null),
  );
}

/**
 * Download a URL and return its bytes, but ONLY if the response is a real
 * media payload — a non-ok status or an HTML body (bot challenge / expired
 * link landing page) yields null rather than feeding garbage to Whisper.
 *
 * Enforces a hard size cap (`maxBytes`, default {@link MAX_MEDIA_BYTES}) two
 * ways: a `content-length` pre-check so we never start a download we already
 * know is too big, and a running-total backstop while streaming for responses
 * that omit or under-report `content-length` (chunked transfers, lying CDNs).
 * An over-cap payload yields null (treated like "no usable bytes").
 *
 * Exported so the Next.js inline fast path can reuse the exact same
 * "downloads to real bytes" test the worker uses.
 */
export async function downloadMediaBytes(
  url: string,
  maxBytes: number = MAX_MEDIA_BYTES,
): Promise<ArrayBuffer | null> {
  try {
    // Host-swap a bare-bucket S3 URL onto the CDN. Callers pass a PERSISTED
    // media URL (e.g. an inspiration row's mirrored `mediaUrl`), and this is an
    // anonymous GET — it 403s once the bucket blocks public access, and the
    // failure is indistinguishable here from "no usable bytes" (returns null),
    // so it would silently degrade transcription rather than raise. No-ops for
    // every non-bucket URL and when MEDIA_CDN_URL is unset.
    const response = await fetch(normalizeStoredMediaUrl(url) ?? url, {
      headers: { "User-Agent": BROWSER_USER_AGENT },
      redirect: "follow",
    });
    const contentType = response.headers.get("content-type") || "";
    if (!response.ok || contentType.includes("text/html")) {
      return null;
    }

    // Pre-check the declared size — bail before downloading a payload we
    // already know exceeds the cap.
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      console.warn(
        `[transcription] media content-length ${declared} exceeds ${maxBytes}-byte cap; skipping`,
      );
      return null;
    }

    // Stream with a running-total backstop for responses that omit or
    // under-report content-length.
    const body = response.body;
    if (body && typeof body.getReader === "function") {
      const reader = body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        received += value.byteLength;
        if (received > maxBytes) {
          await reader.cancel().catch(() => {});
          console.warn(
            `[transcription] media exceeded ${maxBytes}-byte cap mid-stream; aborting`,
          );
          return null;
        }
        chunks.push(value);
      }
      // An EMPTY 200 is not usable media. It is what an expired Instagram CDN
      // link actually returns (measured: 0 bytes in 0.7 s, every time), and a
      // zero-length ArrayBuffer is TRUTHY — so without this every caller's
      // `if (bytes)` accepted it, skipped the remaining rungs, and posted an
      // empty file to Groq. The yt-dlp rung has always had this check
      // (`buf.byteLength > 0`); this makes the HTTP rung agree with it.
      if (received === 0) return null;

      const out = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return out.buffer;
    }

    // No readable stream (e.g. a mocked Response) — buffer fully, then enforce
    // the cap as a post-download backstop.
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength === 0) return null; // see the streaming path above
    if (buffer.byteLength > maxBytes) {
      console.warn(
        `[transcription] media ${buffer.byteLength} bytes exceeds ${maxBytes}-byte cap; discarding`,
      );
      return null;
    }
    return buffer;
  } catch {
    // Network error / DNS failure / expired URL — treat as "no bytes".
    return null;
  }
}

/**
 * Send video bytes to Groq's Whisper API and return the transcript text PLUS
 * the audio length Groq reports for it (see
 * {@link GroqTranscriptionResult} in lib/groq-transcription.ts).
 *
 * Thin file-upload wrapper over the shared low-level caller in
 * lib/groq-transcription.ts (the URL-input path in
 * lib/inspiration/transcribe.ts shares the same request/error code).
 *
 * `attributionReason` is the cost-meter bucket key (see
 * `systemAttributionKey` in lib/usage/attribution.ts) — defaults to the
 * original "public-creator-transcription" so nothing already booked to that
 * bucket moves; pass `attributionReasonForReferenceType(TREND_VIDEO)` (or the
 * literal) to book TrendVideo spend to its own bucket so it's separately
 * observable on the cost dashboard.
 *
 * Throws on a missing API key, a non-ok Groq response, or an empty
 * transcript so callers can surface a clear failure (route → 5xx/422,
 * worker → BullMQ retry + alert).
 *
 * Use this (not the plain-text {@link transcribeBufferWithGroq}) whenever the
 * caller needs to reconcile the ASR daily budget reservation to Groq's REAL
 * reported duration instead of the nominal placeholder — see
 * lib/inspiration/asr-budget.ts's `reconcile`.
 */
export async function transcribeBufferWithGroqDetailed(
  videoBuffer: ArrayBuffer,
  attributionReason: string = "public-creator-transcription",
): Promise<{ text: string; durationSec: number | null }> {
  return requestGroqTranscription(
    {
      file: new Blob([videoBuffer], { type: "video/mp4" }),
      filename: "video.mp4",
    },
    { attributionReason },
  );
}

/**
 * Text-only convenience wrapper over {@link transcribeBufferWithGroqDetailed}
 * — a thin delegate kept so the existing tested contract (a plain
 * `Promise<string>`) and every current caller that only wants the transcript
 * text keep working unchanged. Callers that need to reconcile the ASR daily
 * budget to Groq's REAL reported duration should use
 * {@link transcribeBufferWithGroqDetailed} directly instead.
 */
export async function transcribeBufferWithGroq(
  videoBuffer: ArrayBuffer,
  attributionReason: string = "public-creator-transcription",
): Promise<string> {
  const { text } = await transcribeBufferWithGroqDetailed(
    videoBuffer,
    attributionReason,
  );
  return text;
}

/**
 * Cost-meter attribution bucket for a reference video's Groq spend, keyed by
 * source table so TrendVideo transcription spend is observable separately
 * from PublicCreatorVideo spend on the cost dashboard. Shared by
 * transcribeFromMedia (below) and the route's inline fast path so the two
 * call sites can never pick different buckets for the same type.
 */
export function attributionReasonForReferenceType(
  referenceType: ReferenceVideoType,
): string {
  return referenceType === ReferenceVideoType.TREND_VIDEO
    ? "trend-video-transcription"
    : "public-creator-transcription";
}

/**
 * The 3 columns both PublicCreatorVideo and TrendVideo carry for
 * transcription. Shape is identical across both tables by construction (see
 * prisma/schema.prisma) so a single interface covers both.
 */
interface ReferenceVideoMedia {
  readonly mediaUrl: string | null;
  readonly postUrl: string;
  readonly transcript: string | null;
}

/**
 * Load the transcription-relevant columns from whichever table backs
 * `referenceType`. Paired 1:1 with `persistTranscript` below — both dispatch
 * on the SAME `referenceType`, so the read and write can never target
 * different tables for one call. Exported so the route can reuse the exact
 * dispatch logic instead of duplicating the `if` here.
 */
export async function loadReferenceVideoMedia(
  videoId: string,
  referenceType: ReferenceVideoType,
): Promise<ReferenceVideoMedia | null> {
  const select = { mediaUrl: true, postUrl: true, transcript: true } as const;
  if (referenceType === ReferenceVideoType.TREND_VIDEO) {
    return prisma.trendVideo.findUnique({ where: { id: videoId }, select });
  }
  return prisma.publicCreatorVideo.findUnique({ where: { id: videoId }, select });
}

/**
 * Persist a transcript on whichever table backs `referenceType` — the
 * write-side counterpart to `loadReferenceVideoMedia`. Exported so the route
 * can reuse the exact same dispatch logic instead of duplicating the `if`.
 */
export async function persistTranscript(
  videoId: string,
  referenceType: ReferenceVideoType,
  transcript: string,
): Promise<void> {
  if (referenceType === ReferenceVideoType.TREND_VIDEO) {
    await prisma.trendVideo.update({ where: { id: videoId }, data: { transcript } });
    return;
  }
  await prisma.publicCreatorVideo.update({ where: { id: videoId }, data: { transcript } });
}

/** What {@link resolveTranscriptionBytes} found, and where. */
export interface ResolvedTranscriptionBytes {
  readonly bytes: ArrayBuffer | null;
  /** Which rung produced the bytes — the `rung=` field of the timing log. */
  readonly rung: string;
  /** Set only when the TikTok download-endpoint quota refused this tier. */
  readonly quotaRefusal: string | null;
}

/**
 * The media-bytes ladder, shared by the worker (`transcribeFromMedia`) and the
 * Vercel inline path (`app/api/transcribe/route.ts`).
 *
 * It lives in ONE place because the two callers used to disagree: the route
 * only ever tried the STORED `mediaUrl`, which for Instagram is a CDN link
 * that has always expired by the time anyone clicks Transcribe (measured
 * 2026-09-01: 0 bytes in 0.7 s, every time). So every Instagram paste fell to
 * the queue and paid a worker hop for a job the route could have finished
 * itself in about three seconds. Resolving a FRESH URL over HTTP is the whole
 * fix, and doing it here means the worker cannot drift away from it.
 *
 * Rungs, in order:
 *   1. the stored `mediaUrl` — free when it is still fresh;
 *   2. TikTok via RapidAPI (`downloadTikTokViaRapidApi`) — the only TikTok
 *      path that works from a datacenter IP;
 *   3. yt-dlp downloading the post page — the robust Instagram/YouTube path,
 *      but it needs a BINARY. `allowYtDlp: false` skips it entirely on Vercel,
 *      where spawning it is a guaranteed ENOENT and pure added latency;
 *   4. Instagram via RapidAPI — a fresh `video_versions[0].url` from the same
 *      single-post endpoint the paste-and-attach route already uses, then a
 *      plain download. LAST so the worker's behaviour is byte-identical to
 *      what it does today plus a new final fallback; on Vercel, where rung 3
 *      is skipped, this is the Instagram path.
 *
 * `MAX_MEDIA_BYTES` is enforced by every rung's own downloader, unchanged.
 * Never throws — an exhausted rung yields null bytes and the caller reports an
 * honest failure.
 */
export async function resolveTranscriptionBytes(
  video: { readonly mediaUrl: string | null; readonly postUrl: string },
  { allowYtDlp }: { allowYtDlp: boolean },
): Promise<ResolvedTranscriptionBytes> {
  let bytes: ArrayBuffer | null = null;
  let rung = "none";
  let quotaRefusal: string | null = null;

  if (video.mediaUrl) {
    bytes = await downloadMediaBytes(video.mediaUrl);
    if (bytes) rung = "mediaUrl";
  }

  if (!bytes && video.postUrl && isMirrorableTikTokPageUrl(video.postUrl)) {
    const attempt = await downloadTikTokViaRapidApi(video.postUrl);
    bytes = attempt.bytes;
    if (bytes) rung = "rapidapi";
    quotaRefusal = attempt.quotaRefusal;
  }

  // yt-dlp applies the platform-specific Referer/headers/cookies a bare
  // fetch() does not — which is why `--get-url` + fetch used to 403. TikTok
  // reaches this rung only after the one above failed and will almost
  // certainly fail here too (datacenter IP), but it costs nothing then and
  // still covers local/dev runs on a residential network.
  if (!bytes && allowYtDlp && video.postUrl) {
    bytes = await downloadViaYtDlp(video.postUrl);
    if (bytes) rung = "yt-dlp";
  }

  if (!bytes && video.postUrl && isInstagramPostUrl(video.postUrl)) {
    const fresh = await resolveInstagramMediaUrl(video.postUrl);
    if (fresh) {
      bytes = await downloadMediaBytes(fresh);
      if (bytes) rung = "ig-rapidapi";
    }
  }

  return { bytes, rung, quotaRefusal };
}

/** A public instagram.com post / reel / IGTV permalink. */
function isInstagramPostUrl(url: string): boolean {
  return /instagram\.com\/(p|reel|reels|tv)\//.test(url);
}

/**
 * A FRESH Instagram CDN media URL for a post, via the same single billed
 * RapidAPI call `lib/scrape/fetch-single-video.ts` already makes for a pasted
 * link. Gated by that module's own budget/tier logic; null on every failure
 * (missing key, budget exhausted, private post, no video field).
 *
 * "interactive" tier: someone is waiting on this transcript.
 */
async function resolveInstagramMediaUrl(postUrl: string): Promise<string | null> {
  if (!process.env.RAPIDAPI_KEY) return null;
  try {
    const outcome = await fetchInstagramPostViaRapidApiDetailed(postUrl, {
      tier: "interactive",
    });
    if (outcome.kind !== "ok") return null;
    return outcome.result.mediaUrl ?? null;
  } catch {
    // Budget exhaustion and vendor errors are both "no fresh URL" here — the
    // caller has already tried every other rung and will report an honest
    // download failure.
    return null;
  }
}

/**
 * The HEAVY transcription path — runs ON THE WORKER (which has yt-dlp).
 *
 * 1. Load the reference video (PublicCreatorVideo or TrendVideo, per
 *    `referenceType`). Missing row → throw (404-equivalent).
 * 2. Cached transcript (this row) → short-circuit, return it.
 * 2b. Cross-table transcript cache (lib/inspiration/transcript-lookup.ts) →
 *     short-circuit, persist onto this row, return it. Zero ASR calls. This
 *     is the MAJORITY transcription path (the route returns 202 and this
 *     function does the real work) — skipping this check here would bypass
 *     the cache for most requests.
 * 3. Resolve media: use mediaUrl if it downloads to real (non-HTML) bytes;
 *    otherwise resolve the direct URL from postUrl via yt-dlp and download.
 * 3b. Reserve the shared daily ASR budget (lib/transcribe-budget.ts).
 *     `AsrBudgetExhaustedError` propagates UNCAUGHT — it is a distinct,
 *     retryable throw, never treated as a transcription failure, and (since
 *     it fires before any Groq call or persist) poisons no row state.
 * 4. Send bytes to Groq Whisper. Reconcile the reservation on success, or
 *    release() it on a genuine ASR failure.
 * 5. Persist the transcript on the SAME row it was loaded from, then
 *    write-through the cross-table cache (best-effort) for future requests.
 *
 * `referenceType` defaults to PUBLIC_CREATOR_VIDEO. That default is
 * load-bearing twice over: (a) existing callers (and lib/__tests__/
 * transcription.test.ts) invoke this with a single arg, and (b) BullMQ jobs
 * already enqueued in production when this deploys carry job data with NO
 * `referenceType` field — the worker must keep transcribing those as
 * PublicCreatorVideo rather than throwing on an undefined type.
 *
 * Returns the transcript, or throws on any hard failure (no media, download
 * failure, Groq error, ASR budget exhausted). The worker wrapper
 * (worker/scrape.ts's withWorkerAlerts) turns a throw into a BullMQ retry +
 * alert; the next POST poll then sees either the cached transcript (200) or
 * another processing window.
 */
export async function transcribeFromMedia(
  videoId: string,
  referenceType: ReferenceVideoType = ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
): Promise<string> {
  const video = await loadReferenceVideoMedia(videoId, referenceType);

  if (!video) {
    throw new Error(`Video not found: ${videoId}`);
  }

  // Cached transcript — nothing to do.
  if (video.transcript) {
    return video.transcript;
  }

  // Cross-table transcript cache — this is the MAJORITY transcription path
  // (the route returns 202 and this worker function does the real work), so
  // skipping this check here would bypass the cache for most requests. Same
  // underlying-media identity check as the route's inline path — see
  // lib/inspiration/media-key.ts. Zero ASR calls on a hit.
  const cacheHit = await findCachedTranscript(video.postUrl);
  if (cacheHit) {
    await persistTranscript(videoId, referenceType, cacheHit.transcript);
    return cacheHit.transcript;
  }

  // Stage timing. Nothing recorded a transcription duration anywhere in this
  // codebase before 2026-09-01, so "how long does transcription take?" — the
  // question that sizes the client's poll window — could only be answered by
  // hand-timing runs. One log line per job makes the real distribution
  // readable from the worker logs. Cheap: two Date.now() calls per stage.
  const startedAt = Date.now();

  // 0) The platform's OWN transcript, when it has one (TikTok auto-captions,
  //    YouTube auto-subs). Ahead of every download because a hit costs one
  //    small text fetch instead of a media transfer plus a Groq call — and
  //    spends NO ASR budget, which is why it sits ahead of the reservation
  //    below too. Instagram has no track and always falls through. Never
  //    throws; see lib/inspiration/native-captions.ts.
  const captions = await fetchNativeCaptionTranscript(video.postUrl, {
    allowYtDlp: true,
  });
  if (captions) {
    await persistTranscript(videoId, referenceType, captions);
    await saveCachedTranscript(video.postUrl, captions, referenceType, videoId);
    console.log(
      `[transcribe] timing videoId=${videoId} rung=captions ` +
        `bytes=${captions.length} downloadMs=${Date.now() - startedAt} ` +
        `asrMs=0 totalMs=${Date.now() - startedAt} mediaSec=?`,
    );
    return captions;
  }

  const {
    bytes: videoBuffer,
    rung: downloadRung,
    quotaRefusal: downloadQuotaRefusal,
  } = await resolveTranscriptionBytes(video, { allowYtDlp: true });

  const downloadMs = Date.now() - startedAt;

  if (!videoBuffer) {
    // A download-quota refusal is reported as ITSELF rather than as a generic
    // download error: it is temporary, it is nobody's broken link, and the
    // Ask surface renders this string verbatim as a per-link note (see
    // lib/inspiration/ask-links.ts#buildLinkNote). Only used when the yt-dlp
    // rung below also produced nothing, so a run that still worked stays quiet.
    throw new Error(
      downloadQuotaRefusal ??
        "Could not download the video for transcription. The video URL may be expired or inaccessible.",
    );
  }

  // Shared daily ASR budget gate (lib/transcribe-budget.ts) — reserved
  // immediately before the real Groq call, the layer that actually meters ASR
  // spend for this (majority) worker path. `AsrBudgetExhaustedError` is
  // DELIBERATELY let through uncaught: it must reach the BullMQ processor as
  // a distinct, retryable throw — NEVER treated as a download/transcription
  // failure. It writes nothing (no TranscriptCache row, no persistTranscript
  // call) before this point, so a budget denial here poisons no row state;
  // BullMQ's normal retry (attempts: 2, fixed 5s backoff — see
  // lib/queue.ts's transcribeQueue) picks the job back up rather than any
  // special-cased "permanently failed" handling.
  const reservation = await reserveTranscriptionBudget();

  const asrStartedAt = Date.now();
  let transcript: string;
  let durationSec: number | null;
  try {
    ({ text: transcript, durationSec } = await transcribeBufferWithGroqDetailed(
      videoBuffer,
      attributionReasonForReferenceType(referenceType),
    ));
  } catch (err) {
    // Genuine ASR failure (not a budget denial — that throw happens above,
    // before this try block) — refund the reservation, nothing was
    // transcribed.
    await reservation.release();
    throw err;
  }
  const asrMs = Date.now() - asrStartedAt;

  // Reconcile to Groq's REAL reported duration (F5) — the whole point of the
  // reserve→reconcile lifecycle is metering ACTUAL minutes, not a flat
  // nominal figure per call. A missing/non-positive duration (Groq omitted
  // it) falls back to the reserved nominal seconds rather than fabricating a
  // "real" duration we don't have (mirrors asr-budget.ts's own documented
  // fallback for an unknown duration).
  const actualSec =
    typeof durationSec === "number" && durationSec > 0
      ? durationSec
      : NOMINAL_ASR_SEC;
  await reservation.reconcile(actualSec);

  // Persist the transcript so future polls short-circuit. This is NOT
  // best-effort: the polling client only ever reads the transcript back from
  // the DB, so a transcript that fails to persist is invisible to it. Letting
  // the write throw fails the BullMQ job (retry + alert) instead of silently
  // producing a transcript no one can see. The transcript is returned only
  // after a successful write.
  await persistTranscript(videoId, referenceType, transcript);

  // Write-through the cross-table cache so the next request for the same
  // underlying media (any table, any row) is a free hit. Best-effort
  // internally — never throws.
  await saveCachedTranscript(video.postUrl, transcript, referenceType, videoId);

  // The measurement that sizes TRANSCRIBE_POLL_SCHEDULE_MS in
  // components/posts/useReferenceTranscript.ts. Keep the shape stable — it is
  // grep-able as `[transcribe] timing`.
  console.log(
    `[transcribe] timing videoId=${videoId} rung=${downloadRung} ` +
      `bytes=${videoBuffer.byteLength} downloadMs=${downloadMs} ` +
      `asrMs=${asrMs} totalMs=${Date.now() - startedAt} ` +
      `mediaSec=${durationSec ?? "?"}`,
  );

  return transcript;
}

/**
 * Deterministic, user-visible reason when the scarce tiktok-api23
 * download-endpoint quota has no room left for the transcript tier. Rendered
 * verbatim by lib/inspiration/ask-links.ts#buildLinkNote, so it is written
 * for a creator, not for a log.
 */
export const TIKTOK_DOWNLOAD_QUOTA_MESSAGE =
  "TikTok download quota is used up for now, so transcripts are paused to keep video playback working. Try this link again later.";

/** Outcome of the RapidAPI rung: bytes, or the reason there are none. */
interface TikTokRapidApiDownload {
  bytes: ArrayBuffer | null;
  /** Set only when the download-endpoint quota refused this tier. */
  quotaRefusal: string | null;
}

/**
 * TikTok ONLY: download the video's bytes via RapidAPI `tiktok-api23`, the
 * SAME single strategy first-play mirroring already uses successfully in
 * production (lib/inspiration/video-mirror.ts#mirrorTikTokVideoToStorage).
 *
 * ## Why this rung has to exist, ahead of yt-dlp
 *
 * The 2026-07-25 owner ruling removed every TikTok route into yt-dlp because
 * that path only ever worked behind the IPRoyal residential proxy — TikTok
 * blocks a datacenter IP — and IPRoyal is out of credit by owner decision
 * (see lib/scrape/tiktok-inspiration.ts's module doc). That purge MISSED
 * {@link downloadViaYtDlp} below, which was the ONLY byte source a pasted
 * TikTok link had in this module: TikTok rows deliberately carry no
 * `mediaUrl` (every URL the list endpoint hands back 403s), so rung 1 always
 * yields nothing. The result was that EVERY TikTok transcription failed with
 * "Could not download the video for transcription." This rung restores the
 * path that actually works from the worker.
 *
 * ## The retry loop is load-bearing — do not collapse it to one call
 *
 * The resolve endpoint 204s transiently and a SINGLE call succeeds only ~31%
 * of the time; repeated in-process attempts fix that. The measurements live
 * on `TIKTOK_RESOLVE_ATTEMPTS` in video-mirror.
 *
 * This path deliberately takes {@link TIKTOK_TRANSCRIPT_RESOLVE_ATTEMPTS}
 * (two) rather than playback's five, because every attempt is a billed call
 * against the scarce download-endpoint quota. The full justification lives on
 * that constant. Both constants are still imported from video-mirror rather
 * than re-declared, so the retry DELAY cannot drift between the two TikTok
 * byte paths.
 *
 * ## Budget
 *
 * TWO gates, both inside {@link resolveTikTokPlayableUrl}:
 *
 *   - the plan-wide tiktok-api23 daily budget
 *     (lib/scrape/tiktok-api23-budget.ts), spent at tier "interactive"
 *     because a pasted-link transcript does have a user waiting on it;
 *   - the SEPARATE `/api/download/*` endpoint quota
 *     (lib/scrape/tiktok-download-budget.ts), spent at tier "bulk" so
 *     transcripts are refused at 80% and can never consume the headroom that
 *     keeps inspiration videos playable.
 *
 * The bulk quota is ALSO checked here, before the loop, purely so a refusal
 * can be reported as {@link TIKTOK_DOWNLOAD_QUOTA_MESSAGE} instead of a
 * generic download failure. Enforcement itself stays in the resolver.
 *
 * Returns no bytes on EVERY failure — missing key, budget denial, exhausted
 * retries, unusable bytes — so the caller falls through to the existing
 * yt-dlp rung instead of throwing. Nothing that works today gets worse.
 */
async function downloadTikTokViaRapidApi(
  postUrl: string,
  maxBytes: number = MAX_MEDIA_BYTES,
): Promise<TikTokRapidApiDownload> {
  const apiKey = process.env.RAPIDAPI_KEY;
  if (!apiKey) {
    console.warn(
      "[transcription] no RAPIDAPI_KEY configured — cannot resolve TikTok media",
    );
    return { bytes: null, quotaRefusal: null };
  }

  // Checked BEFORE the loop purely so the refusal can be reported as itself.
  // The real enforcement is inside `resolveTikTokPlayableUrl`, which gates
  // every caller; this read is a cheap Redis GET and fails open with the rest
  // of the module, so a hiccup here just lets the loop run and be gated there.
  const quota = await checkTikTokDownloadBudget("bulk");
  if (!quota.allowed) {
    console.warn(
      `[transcription] TikTok download quota ceiling reached ` +
        `(${quota.spent}/${quota.limit}) — skipping resolve for ${postUrl}`,
    );
    return { bytes: null, quotaRefusal: TIKTOK_DOWNLOAD_QUOTA_MESSAGE };
  }

  for (let attempt = 1; attempt <= TIKTOK_TRANSCRIPT_RESOLVE_ATTEMPTS; attempt++) {
    const resolved = await resolveTikTokPlayableUrl(
      postUrl,
      apiKey,
      "interactive",
      "bulk",
    );
    if (resolved) {
      return { bytes: await downloadMediaBytes(resolved.url, maxBytes), quotaRefusal: null };
    }
    if (attempt < TIKTOK_TRANSCRIPT_RESOLVE_ATTEMPTS) {
      await new Promise((r) =>
        setTimeout(r, TIKTOK_RESOLVE_RETRY_DELAY_MS),
      );
    }
  }

  console.warn(
    `[transcription] RapidAPI resolve failed for ${postUrl} after ` +
      `${TIKTOK_TRANSCRIPT_RESOLVE_ATTEMPTS} attempts`,
  );
  return { bytes: null, quotaRefusal: null };
}

/**
 * yt-dlp format selector for the transcription download: the AUDIO track
 * alone, falling back to a progressive (already-muxed) file when the
 * extractor exposes no audio-only format.
 *
 * ## Why audio-only, measured
 *
 * ASR discards the video frames. Downloading and then re-uploading them was
 * the dominant cost of a transcription. Measured 2026-08-31 against Groq
 * `whisper-large-v3-turbo` with 60.0 s of speech, three runs each:
 *
 *   | payload sent to Groq          | bytes    | Groq wall (median) |
 *   | reel-shaped mp4 (video+audio) | 17.43 MB | 14.3 s             |
 *   | the SAME audio, m4a           |  1.68 MB |  2.4 s             |
 *
 * Both returned a byte-identical 729-character transcript, so this is a pure
 * transfer saving with NO transcription-quality trade-off — not a cheaper
 * model. The same ~10x reduction applies to the yt-dlp DOWNLOAD half, which
 * this selector is what actually shrinks; the upload half shrinks because
 * the smaller file is what {@link transcribeBufferWithGroqDetailed} posts.
 *
 * ## Why this is never worse than the old `mp4/bestvideo*+bestaudio/best`
 *
 * `bestaudio` matches only when the extractor exposes an audio-only format
 * (YouTube/DASH always; Instagram and TikTok sometimes). When it does not,
 * `/best` selects a single progressive stream — exactly what the old selector
 * resolved to on those extractors. Worst case is today's behaviour.
 *
 * `--merge-output-format mp4` went with the old selector and is deliberately
 * gone: neither `bestaudio` nor `best` is a multi-stream selection, so
 * nothing is merged and the ffmpeg remux it forced was pure cost.
 *
 * The container that comes back is whatever the platform serves (m4a, webm/
 * opus, mp4). That is fine even though the upload wrapper hardcodes a
 * `video/mp4` Blob type and a `video.mp4` filename: Groq sniffs the CONTENT,
 * not the filename. Verified 2026-08-31 — m4a and webm/opus bytes posted as
 * `video.mp4` both returned 200 with the same transcript.
 */
export const YT_DLP_TRANSCRIBE_FORMAT = "bestaudio/best";

/**
 * Download a post's media by having yt-dlp fetch the FILE directly (not
 * `--get-url` + a manual fetch). yt-dlp applies the platform-specific
 * Referer/headers/cookies — which a bare `fetch()` of a resolved CDN link
 * does NOT, which is why TikTok CDN links 403'd and broke transcription.
 * Pulls the AUDIO track only (see {@link YT_DLP_TRANSCRIBE_FORMAT}).
 * Downloads to a temp dir, reads the single output file, then cleans up.
 * Honors the {@link MAX_MEDIA_BYTES} cap (yt-dlp `--max-filesize`). Returns
 * null on any failure (treated as "no bytes" by the caller). Tries the bare
 * `yt-dlp` then the `/tmp/yt-dlp` fallback, mirroring resolveVideoUrl.
 */
async function downloadViaYtDlp(
  postUrl: string,
  maxBytes: number = MAX_MEDIA_BYTES,
): Promise<ArrayBuffer | null> {
  const candidates = ["yt-dlp", "/tmp/yt-dlp"];

  for (const binary of candidates) {
    let dir: string | null = null;
    try {
      dir = await mkdtemp(join(tmpdir(), "rt-transcribe-"));
      const outTemplate = join(dir, "media.%(ext)s");

      const ran = await new Promise<boolean>((resolve) => {
        execFile(
          binary,
          [
            "-o",
            outTemplate,
            "--no-playlist",
            "--no-warnings",
            "--no-progress",
            "-f",
            YT_DLP_TRANSCRIBE_FORMAT,
            "--max-filesize",
            String(maxBytes),
            postUrl,
          ],
          { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 },
          (err) => resolve(!err),
        );
      });

      if (ran) {
        const files = await readdir(dir);
        const media = files.find((f) => f.startsWith("media."));
        if (media) {
          const buf = await readFile(join(dir, media));
          if (buf.byteLength > 0 && buf.byteLength <= maxBytes) {
            // Copy into a standalone ArrayBuffer — the Node Buffer may be a
            // view into a larger shared pool, which Blob/FormData would
            // mis-slice.
            return buf.buffer.slice(
              buf.byteOffset,
              buf.byteOffset + buf.byteLength,
            );
          }
        }
      }
    } catch {
      // try the next candidate / give up
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  return null;
}
