/**
 * POST /api/transcribe — Transcribe a PublicCreatorVideo using Groq Whisper.
 *
 * Body: { videoId: string }
 *
 * Response contract:
 *   200 { transcript: string }     — ready (cached, or produced inline from a
 *                                     working mediaUrl that downloads on Vercel)
 *   202 { status: "processing" }   — no transcript yet; a worker job is in
 *                                     flight (idempotent jobId). Poll this
 *                                     endpoint every 5s (~24 tries / 2 min)
 *                                     until it returns 200 { transcript }.
 *   502 { error: string }          — the worker job FAILED terminally (its
 *                                     failedReason); the dead job is cleared so
 *                                     a later POST can retry. Stop polling.
 *   4xx/5xx { error: string }      — hard failure (auth, rate limit, bad body,
 *                                     missing video, missing key) — stop polling.
 *
 * The heavy path — resolving a pasted-link's direct URL via the yt-dlp BINARY
 * (absent on Vercel serverless), downloading, and running Whisper — is done on
 * the Railway scrape worker (which installs yt-dlp). This route keeps only the
 * inline fast path: a stored mediaUrl that downloads to real bytes here. When
 * that path can't produce bytes (mediaUrl null or returns HTML), it enqueues a
 * worker job and returns 202.
 *
 * Ordering matters: cheap, free-of-charge checks (cached transcript, existing
 * job state) run BEFORE the rate limit, so a client polling every 5s for an
 * in-flight job never burns its hourly budget — the limit gates only NEW work
 * (inline transcription or a fresh enqueue).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  downloadMediaBytes,
  transcribeBufferWithGroq,
} from "@/lib/transcription";
import {
  enqueueTranscription,
  transcribeQueue,
  transcribeJobId,
} from "@/lib/queue";

const bodySchema = z.object({
  videoId: z.string().min(1, "videoId is required"),
});

export async function POST(req: NextRequest) {
  const { error: authError, userId } = await requireSession();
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

  // Look up the video record (PublicCreatorVideos are shared inspiration content, not user-owned)
  const video = await prisma.publicCreatorVideo.findUnique({
    where: { id: videoId },
    select: { mediaUrl: true, postUrl: true, transcript: true },
  });

  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  // (1) Cached transcript — cheapest path; also catches a transcript the worker
  // produced between polls. Free: never rate-limited.
  if (video.transcript) {
    return NextResponse.json({ transcript: video.transcript });
  }

  // (2) Reflect the state of any existing worker job BEFORE doing (or charging
  // for) new work. A client polls this endpoint every ~5s; those polls must
  // not consume the rate budget and MUST surface a terminal failure rather
  // than silently re-enqueueing a no-op forever.
  const existingJob = await transcribeQueue.getJob(transcribeJobId(videoId));
  if (existingJob) {
    const state = await existingJob.getState();
    if (state === "failed") {
      // Terminal failure — report it and clear the dead job so a later POST
      // can retry from scratch (the deterministic jobId would otherwise pin a
      // permanently-failed job and make every poll a silent no-op).
      const reason = existingJob.failedReason || "Transcription failed";
      await existingJob.remove().catch(() => {});
      return NextResponse.json({ error: reason }, { status: 502 });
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
      { error: "Transcription rate limit reached. Try again later." },
      { status: 429 },
    );
  }

  // Inline fast path — preserves today's working inspiration-library case.
  // If the stored mediaUrl downloads to real (non-HTML) bytes ON VERCEL, we
  // can transcribe right here without the yt-dlp binary. This path is
  // mediaUrl-only: resolving a pasted post URL needs yt-dlp, which the worker
  // owns. A null mediaUrl or an HTML/expired response yields no bytes and
  // falls through to the worker enqueue below.
  if (video.mediaUrl) {
    const videoBuffer = await downloadMediaBytes(video.mediaUrl);
    if (videoBuffer) {
      try {
        const transcript = await transcribeBufferWithGroq(videoBuffer);

        // Cache transcript in DB — genuinely best-effort here: this response
        // already carries the transcript to the client, so a write failure
        // doesn't hide it (unlike the worker path, which persists-or-fails).
        await prisma.publicCreatorVideo
          .update({ where: { id: videoId }, data: { transcript } })
          .catch(() => {});

        return NextResponse.json({ transcript });
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : "Unknown transcription error";
        return NextResponse.json(
          { error: `Transcription failed: ${message}` },
          { status: 502 },
        );
      }
    }
  }

  // No inline bytes — hand the heavy resolve(yt-dlp) → download → Whisper path
  // to the worker (which has the binary) and tell the caller to poll. The
  // deterministic jobId makes repeated polls idempotent (no job pile-up).
  await enqueueTranscription(videoId);
  return NextResponse.json({ status: "processing" }, { status: 202 });
}
