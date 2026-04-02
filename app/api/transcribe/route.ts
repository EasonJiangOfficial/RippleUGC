/**
 * POST /api/transcribe — Transcribe a video using Deepgram
 *
 * Body: { videoUrl: string, videoId?: string }
 *
 * - videoId: optional PublicCreatorVideo ID to cache the transcript in the DB
 * - videoUrl: URL of the video/audio to transcribe
 *
 * NOTE: Deepgram requires a direct media URL (mp4, mp3, etc.).
 * Social media post URLs (e.g. instagram.com/reel/xxx) will NOT work directly.
 * The caller must provide a direct media URL for transcription to succeed.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  videoUrl: z.string().url("A valid URL is required"),
  videoId: z.string().optional(),
});

export async function POST(req: NextRequest) {
  const { error: authError } = await requireSession();
  if (authError) return authError;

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

  const { videoUrl, videoId } = body;

  // If videoId is provided, check for a cached transcript first
  if (videoId) {
    const existing = await prisma.publicCreatorVideo.findUnique({
      where: { id: videoId },
      select: { transcript: true },
    });
    if (existing?.transcript) {
      return NextResponse.json({ transcript: existing.transcript });
    }
  }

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
        body: JSON.stringify({ url: videoUrl }),
      },
    );

    if (!dgResponse.ok) {
      const errText = await dgResponse.text();
      return NextResponse.json(
        {
          error: `Deepgram API error (${dgResponse.status}): ${errText}`,
        },
        { status: 502 },
      );
    }

    const dgData = await dgResponse.json();

    // Extract transcript text from Deepgram response
    const transcript: string =
      dgData?.results?.channels?.[0]?.alternatives?.[0]?.paragraphs?.transcript ||
      dgData?.results?.channels?.[0]?.alternatives?.[0]?.transcript ||
      "";

    if (!transcript) {
      return NextResponse.json(
        { error: "No transcript could be extracted from the audio" },
        { status: 422 },
      );
    }

    // Cache transcript in DB if videoId was provided
    if (videoId) {
      await prisma.publicCreatorVideo
        .update({
          where: { id: videoId },
          data: { transcript },
        })
        .catch(() => {
          // Non-critical — the transcript is still returned even if caching fails
        });
    }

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
