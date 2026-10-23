/**
 * POST /api/transcribe — Transcribe a reference video (PublicCreatorVideo or
 * TrendVideo — see ReferenceVideoType) using Groq Whisper.
 *
 * Body: { videoId: string, referenceType?: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" }
 *   `referenceType` defaults to "PUBLIC_CREATOR_VIDEO" so existing callers
 *   that only ever sent `videoId` keep working unchanged.
 *
 * Response contract:
 *   200 { transcript: string }     — ready (cached — same row, cross-table
 *                                     cache, or worker-produced between polls
 *                                     — or produced inline from a working
 *                                     mediaUrl that downloads on Vercel)
 *   202 { status: "processing" }   — no transcript yet; a worker job is in
 *                                     flight (idempotent jobId). Poll this
 *                                     endpoint every 5s (~24 tries / 2 min)
 *                                     until it returns 200 { transcript }.
 *   429 { error, code: "rate_limited" }         — per-user hourly rate limit.
 *   429 { error, code: "asr_budget_exhausted",
 *         retryAt }                             — the SHARED daily ASR budget
 *                                     (lib/transcribe-budget.ts) is spent. The
 *                                     `code` is what makes this machine-
 *                                     distinguishable from the rate limit
 *                                     above AND from the 502 below — a budget
 *                                     denial is NOT a transcription failure.
 *   502 { error, reference }       — the worker job FAILED terminally, or the
 *                                     inline Groq call itself failed. The dead
 *                                     job is cleared so a later POST can retry.
 *                                     Stop polling. `error` is CREATOR-FACING
 *                                     copy derived from the internal reason
 *                                     (lib/inspiration/transcribe-failure-copy),
 *                                     never the reason itself — that is logged
 *                                     server-side. `reference` is the row id,
 *                                     the diagnostic handle for support.
 *   4xx/5xx { error: string }      — hard failure (auth, bad body, missing
 *                                     video, missing key) — stop polling. The
 *                                     404 also carries `reference`.
 *
 * ⚠️ No response body on this route may contain a raw internal error string.
 * The 502 used to return BullMQ's `failedReason` verbatim, which is how a
 * creator pasting an Instagram link was shown "Video not found: cmti7epk…" —
 * a cuid as the entire message. Vendor lines (`tiktok-api23 download-endpoint
 * quota exhausted for tier=…`) and yt-dlp stderr reach the same branch. Guarded
 * by lib/inspiration/__tests__/transcribe-failure-copy.test.ts.
 *
 * The heavy path — resolving a pasted-link's direct URL via the yt-dlp BINARY
 * (absent on Vercel serverless), downloading, and running Whisper — is done on
 * the Railway scrape worker (which installs yt-dlp). This route keeps only the
 * inline fast path: a stored mediaUrl that downloads to real bytes here. When
 * that path can't produce bytes (mediaUrl null or returns HTML), it enqueues a
 * worker job and returns 202.
 *
 * Ordering matters: cheap, free-of-charge checks (cached transcript, the
 * cross-table transcript cache, existing job state) run BEFORE the rate
 * limit, so a client polling every 5s for an in-flight job never burns its
 * hourly budget — the limit gates only NEW work (inline transcription or a
 * fresh enqueue), and the shared ASR daily budget gate sits just inside that,
 * immediately before any actual ASR call/enqueue.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { ReferenceVideoType } from "@prisma/client";
import { requireInspirationUser } from "@/lib/plan";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  resolveTranscriptionBytes,
  transcribeBufferWithGroqDetailed,
  attributionReasonForReferenceType,
  loadReferenceVideoMedia,
  persistTranscript,
} from "@/lib/transcription";
import { fetchNativeCaptionTranscript } from "@/lib/inspiration/native-captions";
import {
  ASR_DIRECT_UPLOAD_MAX_BYTES,
  processedAudioSeconds,
} from "@/lib/groq-transcription";
import {
  enqueueTranscription,
  transcribeQueue,
  transcribeJobId,
} from "@/lib/queue";
import {
  findCachedTranscript,
  saveCachedTranscript,
} from "@/lib/inspiration/transcript-lookup";
import {
  reserveTranscriptionBudget,
  isAsrBudgetExhausted,
  isAsrBudgetExhaustedReason,
  type TranscriptionBudgetReservation,
} from "@/lib/transcribe-budget";
import {
  NOMINAL_ASR_SEC,
  nextAsrBudgetResetAt,
} from "@/lib/inspiration/asr-budget";
import {
  transcribeFailureCopy,
  TRANSCRIBE_FAILURE_NOT_FOUND,
} from "@/lib/inspiration/transcribe-failure-copy";

/**
 * The inline path now RESOLVES media over HTTP (a RapidAPI lookup, then a CDN
 * download) and runs Whisper, so it needs more than the platform's short
 * default. Sized from the measured worst case, not guessed: the TikTok rung
 * takes up to 2 resolve attempts with a retry delay (~15 s each on timeout),
 * the download is capped at MAX_MEDIA_BYTES, and Groq returns in 0.4–0.9 s for
 * a reel-length clip. Typical end-to-end is ~3 s.
 *
 * 120 s is roughly 10x that worst case while staying well under Vercel Pro's
 * 300 s ceiling — deliberately the SMALLEST value with real headroom rather
 * than the maximum, because a hung request holds a function slot for exactly
 * this long before the client falls back to the 202/poll path.
 */
export const maxDuration = 120;

/** Downloads and spawns; never Edge. */
export const runtime = "nodejs";

const bodySchema = z.object({
  videoId: z.string().min(1, "videoId is required"),
  // Matches the local idiom in app/api/posts/[id]/reference-video/route.ts:
  // a plain z.enum of the two wire values, defaulting to the legacy-only
  // supported type so callers that only ever sent `videoId` are unaffected.
  referenceType: z
    .enum(["TREND_VIDEO", "PUBLIC_CREATOR_VIDEO"])
    .default("PUBLIC_CREATOR_VIDEO"),
});

export async function POST(req: NextRequest) {
  // ⬅️ WAS `requireSession()` (2026-09-03). Both `referenceType` values it
  // accepts — TREND_VIDEO and PUBLIC_CREATOR_VIDEO — are INSPIRATION-corpus
  // rows (see `loadReferenceVideoMedia` below: "both are shared inspiration
  // content, not user-owned"), so this route is a transcript read path INTO
  // the library. It was session-only on the reasoning that the corpus behind
  // it was open to every sold tier; the owner ended that on 2026-09-03
  // (*"limit the inspiration page to pro and max plan no lite"*), and an
  // ungated replay would have handed LITE the transcripts of a library it
  // cannot open — while spending real ASR budget to do it.
  const { error: authError, userId } = await requireInspirationUser();
  if (authError) return authError;

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch (err) {
    const message =
      err instanceof z.ZodError
        ? err.errors.map((e) => e.message).join(", ")
        : "Invalid request body";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const { videoId } = body;
  const referenceType = ReferenceVideoType[body.referenceType];

  // Look up the video record — dispatches to PublicCreatorVideo or TrendVideo
  // per referenceType (both are shared inspiration content, not user-owned).
  const video = await loadReferenceVideoMedia(videoId, referenceType);

  if (!video) {
    // The client holds a row id we can no longer load. `videoId` rides the
    // response as `reference` (and the log line below) so support can trace
    // it, but a bare cuid is never the creator's whole error message — see
    // lib/inspiration/transcribe-failure-copy.ts.
    console.error(
      `[transcribe] reference row not found videoId=${videoId} referenceType=${referenceType}`,
    );
    return NextResponse.json(
      { error: TRANSCRIBE_FAILURE_NOT_FOUND, reference: videoId },
      { status: 404 },
    );
  }

  // (1) Cached transcript — cheapest path; also catches a transcript the worker
  // produced between polls. Free: never rate-limited.
  if (video.transcript) {
    return NextResponse.json({ transcript: video.transcript });
  }

  // (1b) Cross-table transcript cache — the SAME underlying media may already
  // have a transcript on a DIFFERENT row (a different table, or a duplicate
  // row within the same table — see lib/inspiration/media-key.ts for why the
  // URL-derived identity, not the stored platformVideoId column, is what's
  // trustworthy here). Free, not rate-limited, and — the whole point — ZERO
  // ASR calls. Must run BEFORE the existing-job check and the rate limit, same
  // as (1) above.
  const cacheHit = await findCachedTranscript(video.postUrl);
  if (cacheHit) {
    // Best-effort: this response already carries the transcript, so a write
    // failure doesn't hide it from the client.
    await persistTranscript(videoId, referenceType, cacheHit.transcript).catch(
      () => {},
    );
    return NextResponse.json({ transcript: cacheHit.transcript });
  }

  // (2) Reflect the state of any existing worker job BEFORE doing (or charging
  // for) new work. A client polls this endpoint every ~5s; those polls must
  // not consume the rate budget and MUST surface a terminal failure rather
  // than silently re-enqueueing a no-op forever.
  const existingJob = await transcribeQueue.getJob(
    transcribeJobId(videoId, referenceType),
  );
  if (existingJob) {
    const state = await existingJob.getState();
    if (state === "failed") {
      // Clear the dead job either way so a later POST can retry from scratch
      // (the deterministic jobId would otherwise pin a permanently-failed job
      // and make every poll a silent no-op).
      const reason = existingJob.failedReason || "Transcription failed";
      await existingJob.remove().catch(() => {});

      // A job that died because the WORKER was denied ASR budget is NOT a
      // terminal failure — it is the same recoverable "try later" condition
      // the pre-flight gate below returns 429 for, and it must be reported
      // identically. Reporting it as a 502 would tell the client to STOP
      // POLLING on content that is perfectly transcribable tomorrow — which
      // is precisely the looter2 bug (a budget denial recorded as "this is
      // permanently gone"). BullMQ persists only the message string, hence
      // the marker-token check. See lib/transcribe-budget.ts.
      if (isAsrBudgetExhaustedReason(reason)) {
        return NextResponse.json(
          {
            error:
              "Transcription is temporarily at capacity. Please try again later.",
            code: "asr_budget_exhausted",
            retryAt: nextAsrBudgetResetAt().toISOString(),
          },
          { status: 429 },
        );
      }

      // Genuine terminal failure — the 502 "stop polling" contract is
      // unchanged, but `reason` is an INTERNAL string (yt-dlp stderr, a
      // vendor's quota line, `Video not found: <cuid>`) and is no longer the
      // creator's error message. The raw text is logged here and the row id
      // rides the body as `reference`, so the failure stays diagnosable while
      // the user reads plain words. See
      // lib/inspiration/transcribe-failure-copy.ts.
      console.error(
        `[transcribe] job failed videoId=${videoId} referenceType=${referenceType}: ${reason}`,
      );
      return NextResponse.json(
        { error: transcribeFailureCopy(reason), reference: videoId },
        { status: 502 },
      );
    }
    if (state !== "completed") {
      // active / waiting / delayed / prioritized / paused — still in flight.
      // A plain poll of existing work: cheap, not rate-limited.
      return NextResponse.json({ status: "processing" }, { status: 202 });
    }
    // completed but no transcript in the DB (step 1 already returned if there
    // was one) — a stale retained job. Drop it so the new-work path re-runs.
    await existingJob.remove().catch(() => {});
  }

  // ── Everything below is NEW work (inline transcription or a fresh enqueue) ──

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "GROQ_API_KEY is not configured" },
      { status: 500 },
    );
  }

  // Gate only the new-work path — the cached/in-flight polls above stay free,
  // so a 2-minute job's ~24 polls never exhaust the hourly budget.
  const rl = await checkRateLimit(`transcribe:${userId}`, {
    maxRequests: 20,
    windowSec: 3600,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: "Transcription rate limit reached. Try again later.",
        code: "rate_limited",
      },
      { status: 429 },
    );
  }

  // Shared daily ASR budget gate (lib/transcribe-budget.ts) — the LAST guard
  // before any actual ASR work, whether that work happens right here (inline)
  // or on the worker (enqueue below). A denial here is NOT a transcription
  // failure: it gets its own `code` so the client can tell it apart from both
  // the rate limit above and the 502 below.
  let reservation: TranscriptionBudgetReservation;
  try {
    reservation = await reserveTranscriptionBudget();
  } catch (err) {
    if (isAsrBudgetExhausted(err)) {
      return NextResponse.json(
        {
          error: "Transcription is temporarily at capacity. Please try again later.",
          code: "asr_budget_exhausted",
          retryAt: err.retryAt.toISOString(),
        },
        { status: 429 },
      );
    }
    throw err;
  }

  // (3a) The platform's OWN transcript — TikTok auto-captions, fetched over
  // plain HTTP, so this rung works on Vercel. Ahead of every download because
  // a hit is a ~2 KB text fetch instead of a media transfer plus a Groq call.
  // It spends no ASR at all, so the reservation taken above is RELEASED, not
  // reconciled — booking minutes for a transcription that never ran would
  // shrink the shared daily ceiling for everyone else. Never throws.
  const captions = await fetchNativeCaptionTranscript(video.postUrl, {
    // No yt-dlp binary on Vercel; YouTube captions stay a worker rung.
    allowYtDlp: false,
  });
  if (captions) {
    await reservation.release();
    await persistTranscript(videoId, referenceType, captions).catch(() => {});
    await saveCachedTranscript(video.postUrl, captions, referenceType, videoId);
    return NextResponse.json({ transcript: captions });
  }

  // (3b) Inline fast path. Runs the SHARED byte ladder
  // (lib/transcription.ts's resolveTranscriptionBytes) with yt-dlp disabled —
  // no binary here, and spawning it would be a guaranteed ENOENT. That ladder
  // is what makes a pasted Instagram or TikTok link finish on the FIRST
  // request: the stored Instagram CDN mediaUrl has always expired by the time
  // anyone clicks Transcribe (0 bytes in 0.7 s, every time), so this route
  // used to enqueue a worker job for work it could do itself in ~3 s. It now
  // resolves a FRESH media URL over HTTP instead. YouTube (yt-dlp only) and
  // any rung that yields nothing still fall through to the 202 + enqueue
  // below, unchanged.
  //
  // Capped at Groq's direct-upload limit, NOT MAX_MEDIA_BYTES: a longer video
  // (2-3 minutes of 720p is already past 25 MB) was uploaded whole, Groq reset
  // the upload, and the creator got a 502. Over the limit, the download stops
  // at the Content-Length check (or mid-stream) and the job goes to the
  // worker, which extracts the audio with ffmpeg (absent here).
  //
  // A paid rung (TikTok / Instagram RapidAPI) may have resolved a FRESH url
  // to find that out. It rides to the worker in the job data, never onto the
  // row, so the worker tries it first instead of paying for the same
  // resolve again (the scarce TikTok download quota). Expired by then: the
  // worker falls through to its normal rungs.
  let hintMediaUrl: string | null = null;
  {
    const {
      bytes: videoBuffer,
      oversize,
      sourceUrl,
    } = await resolveTranscriptionBytes(video, {
      allowYtDlp: false,
      maxBytes: ASR_DIRECT_UPLOAD_MAX_BYTES,
    });
    if (oversize) {
      console.log(
        `[transcribe] media over the ${ASR_DIRECT_UPLOAD_MAX_BYTES}-byte direct-upload limit; handing to the worker videoId=${videoId}`,
      );
      if (sourceUrl && sourceUrl !== video.mediaUrl) hintMediaUrl = sourceUrl;
    }
    if (videoBuffer) {
      try {
        const { text: transcript, durationSec } =
          await transcribeBufferWithGroqDetailed(
            videoBuffer,
            attributionReasonForReferenceType(referenceType),
          );

        // Cache transcript in DB — genuinely best-effort here: this response
        // already carries the transcript to the client, so a write failure
        // doesn't hide it (unlike the worker path, which persists-or-fails).
        await persistTranscript(videoId, referenceType, transcript).catch(
          () => {},
        );
        // Write-through the cross-table cache so the NEXT request for the
        // same underlying media (any table, any row) is a free hit. Already
        // best-effort internally — never throws.
        await saveCachedTranscript(
          video.postUrl,
          transcript,
          referenceType,
          videoId,
        );

        // Reconcile to Groq's REAL reported duration (F5) instead of
        // rewriting the same nominal placeholder that was already reserved
        // (a no-op that made the daily budget meter call COUNT, not real
        // minutes). A missing/non-positive duration (Groq omitted it) falls
        // back to the reserved nominal seconds — never fabricates a "real"
        // duration we don't have — mirroring asr-budget.ts's own documented
        // fallback for an unknown/omitted duration.
        const actualSec =
          typeof durationSec === "number" && durationSec > 0
            ? durationSec
            : NOMINAL_ASR_SEC;
        await reservation.reconcile(actualSec);

        return NextResponse.json({ transcript });
      } catch (err: unknown) {
        // Book what Groq actually processed (a clip whose text was all
        // filtered out, or had no speech, still used its minutes); refund
        // only when Groq processed nothing. The 502 shape is UNCHANGED.
        const processedSec = processedAudioSeconds(err);
        if (processedSec > 0) await reservation.reconcile(processedSec);
        else await reservation.release();
        const message =
          err instanceof Error ? err.message : "Unknown transcription error";
        // Same rule as the dead-job branch above: a Groq/vendor error string
        // is a log line, not user copy.
        console.error(
          `[transcribe] inline transcription failed videoId=${videoId} referenceType=${referenceType}: ${message}`,
        );
        return NextResponse.json(
          { error: transcribeFailureCopy(message), reference: videoId },
          { status: 502 },
        );
      }
    }
  }

  // No inline bytes — hand the heavy resolve(yt-dlp) → download → Whisper path
  // to the worker (which has the binary) and tell the caller to poll. The
  // deterministic jobId makes repeated polls idempotent (no job pile-up).
  //
  // Budget accounting across the two layers: the reservation taken above acts
  // as an ADMISSION CHECK — it fails fast with a 429 rather than queueing work
  // that provably can't run — but the worker (lib/transcription.ts's
  // transcribeFromMedia) books its OWN minutes immediately before the real
  // Groq call, and that is the authoritative meter. So we RELEASE the hold
  // once the job is safely queued; keeping both booked would charge the day
  // TWICE (2 × NOMINAL_ASR_SEC) for one transcription, tripping the shared
  // ceiling at roughly half the real spend and denying users transcripts that
  // are comfortably within budget. Double-counting a cost guard is not
  // "conservative" — it manufactures capacity denials out of an accounting
  // error. The gap between release and the worker's own reservation is safe:
  // enqueueing is not itself ASR spend, and the worker re-checks the budget
  // at execution time.
  try {
    if (hintMediaUrl) {
      await enqueueTranscription(videoId, referenceType, { hintMediaUrl });
    } else {
      await enqueueTranscription(videoId, referenceType);
    }
  } catch (err) {
    // The job never got queued — refund so this attempt doesn't leak a hold.
    await reservation.release();
    throw err;
  }
  await reservation.release();
  return NextResponse.json({ status: "processing" }, { status: 202 });
}
