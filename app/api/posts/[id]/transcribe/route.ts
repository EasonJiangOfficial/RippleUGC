/**
 * POST /api/posts/[id]/transcribe — transcribe the post's OWN uploaded video.
 *
 * Reuses the Inspiration pipeline's ASR (Groq) stack end-to-end:
 *   - lib/inspiration/transcribe.ts `transcribeFromUrlWithOutcome` — the
 *     lowest-level transcribe-by-URL helper (Groq fetches the media itself, so
 *     we only POST a URL; no local download, serverless-safe). We use the
 *     structured-outcome variant so we can reconcile the daily budget to Groq's
 *     real reported audio duration.
 *   - lib/inspiration/asr-budget.ts `reserveDailyAsrBudget` — the global daily
 *     ASR minutes cap. Intentionally the SAME Redis counter the Inspiration
 *     enrichment uses: both features draw on one ASR quota, so a shared cap is
 *     the correct cost guard (not inspiration-specific). We reserve a nominal
 *     minute (or the known duration) up front and reconcile to the real
 *     transcribed length after success.
 *   - plus a per-user sliding-window rate limit (lib/rate-limit) so a single
 *     creator can't burn the shared daily budget with force re-runs.
 *
 * Scope: ScheduledPost ONLY (`where: { id, userId }` — same ownership pattern
 * as the page GET's primary branch). The GET's synced fallbacks
 * (UnifiedVideo / PlatformPost ids) are deliberately NOT supported: those
 * payloads have no uploaded source video (`video: null`, `videoUrl: null` —
 * PlatformPost.mediaUrl is a thumbnail image, not playable media) and no
 * ScheduledPost row to persist the transcript on. The UI hides the action for
 * them, and an unknown/foreign/synced id uniformly 404s here.
 *
 * Media source: the post's uploaded video via a presigned S3 GET URL
 * (lib/storage `createSignedDownloadUrl`) — works regardless of bucket ACL,
 * exactly how the publish worker fetches the same object. A published
 * target's platform URL is NOT used as a fallback (yt-dlp is absent on
 * Vercel and the ASR provider can't ingest an HTML post page).
 *
 * Idempotent: a stored transcript is returned as-is (no ASR call, no
 * rate-limit consumption) unless body `{ force: true }` asks for a re-run.
 *
 * Status codes:
 *   200 { transcript, transcribedAt, cached } — success (cached or fresh)
 *   400 invalid request body
 *   401 unauthorized
 *   404 post not found / not owned / synced-fallback id
 *   422 post has no uploaded video to transcribe
 *   429 per-user rate limit or daily ASR budget reached
 *   502 transcription returned nothing usable (retryable)
 *   503 GROQ_API_KEY not configured
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import {
  hasAsrKey,
  transcribeFromUrlWithOutcome,
} from "@/lib/inspiration/transcribe";
import {
  reserveDailyAsrBudget,
  NOMINAL_ASR_SEC,
} from "@/lib/inspiration/asr-budget";
import { checkRateLimit } from "@/lib/rate-limit";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  /** Re-run transcription even when a transcript is already stored. */
  force: z.boolean().optional(),
});

/** Per-user cap on actual transcription runs (cached returns don't count). */
const RATE_LIMIT = { maxRequests: 10, windowSec: 60 * 60 } as const;

export async function POST(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  // Body is optional — a bare POST means "transcribe, no options". Only a
  // present-but-malformed body is a 400.
  let force = false;
  const raw = await req.text();
  if (raw.trim().length > 0) {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }
    force = parsed.data.force ?? false;
  }

  // Ownership in the WHERE clause — never query-then-check (same rule the
  // page GET documents for its fallback queries).
  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    select: {
      id: true,
      transcript: true,
      transcribedAt: true,
      video: { select: { storagePath: true, durationSec: true } },
    },
  });
  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  // Idempotent fast path — BEFORE the rate limit / budget guards, so merely
  // re-reading a stored transcript never consumes quota or 429s.
  if (post.transcript && !force) {
    return NextResponse.json({
      transcript: post.transcript,
      transcribedAt: post.transcribedAt?.toISOString() ?? null,
      cached: true,
    });
  }

  if (!post.video) {
    return NextResponse.json(
      { error: "This post has no uploaded video to transcribe." },
      { status: 422 },
    );
  }

  if (!hasAsrKey()) {
    return NextResponse.json(
      { error: "Transcription is not configured on this server." },
      { status: 503 },
    );
  }


  // Presigned GET URL FIRST — it consumes no quota, so a signing failure
  // (422) can never burn the caller's rate slot or the day's ASR budget.
  let mediaUrl: string;
  try {
    mediaUrl = await createSignedDownloadUrl(post.video.storagePath);
  } catch (err) {
    console.error("[transcribe-post] failed to sign video URL:", err);
    return NextResponse.json(
      { error: "The video file could not be accessed. Try again later." },
      { status: 422 },
    );
  }

  // Per-user limiter (cheap, fail-open). Deliberately NOT refunded on a
  // downstream transcription failure — the slot throttles hammering a failing
  // service; only the BUDGET minutes (a real-money proxy) are refunded.
  const limit = await checkRateLimit(`transcribe-post:${userId}`, RATE_LIMIT);
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: `You've hit the transcription limit. Try again in ${Math.ceil(
          limit.retryAfterSec / 60,
        )} min.`,
        retryAfterSec: limit.retryAfterSec,
      },
      { status: 429 },
    );
  }

  // Global daily ASR minutes cap (shared with Inspiration enrichment).
  // Reserve the video's KNOWN duration when we have it, otherwise a NOMINAL
  // minute (never 0 — a 0 reservation could never trip the cap, the very bug
  // this route shares with the enrichment workers). After a successful
  // transcribe we RECONCILE to Groq's real reported duration; a failure
  // RELEASES the reservation so failed attempts don't eat the budget.
  const reservedSec =
    post.video.durationSec && post.video.durationSec > 0
      ? post.video.durationSec
      : NOMINAL_ASR_SEC;
  const reservation = await reserveDailyAsrBudget(reservedSec);
  if (!reservation.allowed) {
    return NextResponse.json(
      { error: "Daily transcription budget reached. Try again tomorrow." },
      { status: 429 },
    );
  }

  const outcome = await transcribeFromUrlWithOutcome(mediaUrl);
  if (outcome.status !== "ok") {
    // transcribeFromUrlWithOutcome never throws on recoverable problems — a
    // non-"ok" status covers ASR provider errors, unfetchable media, and empty
    // audio alike. There is no transcript to persist, so it is always a 502 —
    // but the budget settlement differs by cause (F3):
    if (outcome.status === "empty") {
      // Groq FETCHED + PROCESSED the audio; it just had no speech. Those
      // minutes are REAL ASR spend, so reconcile the reservation to Groq's
      // reported length (falling back to the reserved estimate when Groq
      // omitted a duration) rather than refunding it.
      await reservation.reconcile(
        outcome.durationSec && outcome.durationSec > 0
          ? outcome.durationSec
          : reservedSec,
      );
    } else {
      // skipped / error / media-unfetchable — ASR never processed audio, so
      // refund the budget minutes: nothing was transcribed.
      await reservation.release();
    }
    return NextResponse.json(
      { error: "Transcription failed: the video may have no speech, or the service is busy. Try again." },
      { status: 502 },
    );
  }

  const transcript = outcome.transcript;
  // Reconcile the reservation to the audio minutes Groq actually reported
  // (fall back to the reserved estimate when Groq didn't report a duration).
  await reservation.reconcile(
    outcome.durationSec && outcome.durationSec > 0
      ? outcome.durationSec
      : reservedSec,
  );

  const transcribedAt = new Date();
  await prisma.scheduledPost.update({
    where: { id: post.id },
    data: { transcript, transcribedAt },
  });

  return NextResponse.json({
    transcript,
    transcribedAt: transcribedAt.toISOString(),
    cached: false,
  });
}
