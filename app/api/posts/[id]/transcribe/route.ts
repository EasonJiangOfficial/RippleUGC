/**
 * POST /api/posts/[id]/transcribe — transcribe the post's OWN uploaded video.
 *
 * Reuses the Inspiration pipeline's Deepgram stack end-to-end:
 *   - lib/inspiration/deepgram.ts `transcribeFromUrl` — the lowest-level
 *     transcribe-by-URL helper (Deepgram fetches the media itself, so we only
 *     POST a URL; no local download, serverless-safe).
 *   - lib/inspiration/asr-budget.ts `assertWithinDailyAsrBudget` — the global
 *     daily Deepgram minutes cap. Intentionally the SAME Redis counter the
 *     Inspiration enrichment uses: both features draw on one Deepgram quota,
 *     so a shared cap is the correct cost guard (not inspiration-specific).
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
 * Vercel and Deepgram can't ingest an HTML post page).
 *
 * Idempotent: a stored transcript is returned as-is (no Deepgram call, no
 * rate-limit consumption) unless body `{ force: true }` asks for a re-run.
 *
 * Status codes:
 *   200 { transcript, transcribedAt, cached } — success (cached or fresh)
 *   400 invalid request body
 *   401 unauthorized
 *   404 post not found / not owned / synced-fallback id
 *   422 post has no uploaded video to transcribe
 *   429 per-user rate limit or daily ASR budget reached
 *   502 Deepgram returned nothing usable (retryable)
 *   503 DEEPGRAM_API_KEY not configured
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { hasDeepgramKey, transcribeFromUrl } from "@/lib/inspiration/deepgram";
import { assertWithinDailyAsrBudget } from "@/lib/inspiration/asr-budget";
import { checkRateLimit } from "@/lib/rate-limit";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  /** Re-run Deepgram even when a transcript is already stored. */
  force: z.boolean().optional(),
});

/** Per-user cap on actual Deepgram runs (cached returns don't count). */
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

  if (!hasDeepgramKey()) {
    return NextResponse.json(
      { error: "Transcription is not configured on this server." },
      { status: 503 },
    );
  }

  // Per-user limiter first (cheap, fail-open), then the shared daily budget.
  const limit = await checkRateLimit(`transcribe-post:${userId}`, RATE_LIMIT);
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: `You've hit the transcription limit — try again in ${Math.ceil(
          limit.retryAfterSec / 60,
        )} min.`,
        retryAfterSec: limit.retryAfterSec,
      },
      { status: 429 },
    );
  }

  // Global daily Deepgram minutes cap (shared with Inspiration enrichment).
  // durationSec may be unknown (null) — the guard counts that as 0 minutes
  // and still enforces the day's running total.
  const withinBudget = await assertWithinDailyAsrBudget(
    post.video.durationSec ?? 0,
  );
  if (!withinBudget) {
    return NextResponse.json(
      { error: "Daily transcription budget reached — try again tomorrow." },
      { status: 429 },
    );
  }

  // Presigned GET URL for the video object — Deepgram fetches it directly.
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

  const transcript = await transcribeFromUrl(mediaUrl);
  if (!transcript) {
    // transcribeFromUrl never throws on recoverable problems — null covers
    // Deepgram errors, unfetchable media, and empty audio alike.
    return NextResponse.json(
      { error: "Transcription failed — the video may have no speech, or the service is busy. Try again." },
      { status: 502 },
    );
  }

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
