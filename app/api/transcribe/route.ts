/**
 * POST /api/transcribe — Transcribe a video using Deepgram
 *
 * Body: { videoId: string }
 *
 * - videoId: PublicCreatorVideo ID — looks up the direct mediaUrl for transcription
 *
 * For Instagram: uses the Graph API media_url (direct CDN link).
 * For TikTok: uses the postUrl and attempts transcription (may fail
 * if the URL doesn't resolve to a direct media stream).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const bodySchema = z.object({
  videoId: z.string().min(1, "videoId is required"),
});

export async function POST(req: NextRequest) {
  const { error: authError, userId } = await requireSession();
  if (authError) return authError;

  const rl = await checkRateLimit(`transcribe:${userId}`, { maxRequests: 10, windowSec: 3600 });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Transcription rate limit reached. Try again later." }, { status: 429 });
  }

  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "DEEPGRAM_API_KEY is not configured" },
      { status: 500 },
    );
  }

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

  // Look up the video record
  const video = await prisma.publicCreatorVideo.findUnique({
    where: { id: videoId },
    select: { mediaUrl: true, postUrl: true, transcript: true },
  });

  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  // Return cached transcript if available
  if (video.transcript) {
    return NextResponse.json({ transcript: video.transcript });
  }

  // Use mediaUrl (direct CDN) if available, fall back to postUrl
  const transcriptionUrl = video.mediaUrl || video.postUrl;

  // Call Deepgram REST API
  try {
    const dgResponse = await fetch(
      "https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true&paragraphs=true",
      {
        method: "POST",
        headers: {
          Authorization: `Token ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ url: transcriptionUrl }),
      },
    );

    if (!dgResponse.ok) {
      const errText = await dgResponse.text();
      console.error(
        `[transcribe] Deepgram error for video ${videoId}: ${dgResponse.status} ${errText}`,
      );
      return NextResponse.json(
        {
          error: `Transcription service error (${dgResponse.status}). The video URL may not be directly accessible.`,
        },
        { status: 502 },
      );
    }

    const dgData = await dgResponse.json();

    // Extract transcript text from Deepgram response
    const transcript: string =
      dgData?.results?.channels?.[0]?.alternatives?.[0]?.paragraphs
        ?.transcript ||
      dgData?.results?.channels?.[0]?.alternatives?.[0]?.transcript ||
      "";

    if (!transcript) {
      return NextResponse.json(
        { error: "No transcript could be extracted from the audio" },
        { status: 422 },
      );
    }

    // Cache transcript in DB
    await prisma.publicCreatorVideo
      .update({
        where: { id: videoId },
        data: { transcript },
      })
      .catch(() => {
        // Non-critical — the transcript is still returned even if caching fails
      });

    return NextResponse.json({ transcript });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Unknown transcription error";
    return NextResponse.json(
      { error: `Transcription failed: ${message}` },
      { status: 500 },
    );
  }
}
