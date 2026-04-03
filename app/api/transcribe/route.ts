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
    let dgResponse: Response;

    if (video.mediaUrl) {
      // Direct CDN URL — pass as URL reference to Deepgram
      dgResponse = await fetch(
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
    } else {
      // No direct media URL — try downloading the video and uploading binary to Deepgram
      // This handles TikTok/Instagram page URLs where Deepgram can't fetch directly
      let videoBuffer: ArrayBuffer;
      try {
        const videoResponse = await fetch(transcriptionUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          },
          redirect: "follow",
        });

        if (!videoResponse.ok) {
          return NextResponse.json(
            { error: "Could not download the video for transcription. The video URL may be expired or inaccessible." },
            { status: 502 },
          );
        }

        const contentType = videoResponse.headers.get("content-type") || "";
        // If we got HTML back instead of a video, the URL is a page, not a media file
        if (contentType.includes("text/html")) {
          return NextResponse.json(
            { error: "This video cannot be transcribed automatically — the platform doesn't provide a direct media link. Try a video with a direct URL." },
            { status: 422 },
          );
        }

        videoBuffer = await videoResponse.arrayBuffer();
      } catch {
        return NextResponse.json(
          { error: "Failed to download the video for transcription." },
          { status: 502 },
        );
      }

      dgResponse = await fetch(
        "https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true&paragraphs=true",
        {
          method: "POST",
          headers: {
            Authorization: `Token ${apiKey}`,
            "Content-Type": "application/octet-stream",
          },
          body: videoBuffer,
        },
      );
    }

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
