/**
 * POST /api/transcribe — Transcribe a video using Groq Whisper API (free)
 *
 * Body: { videoId: string }
 *
 * Downloads the video, sends audio to Groq's whisper-large-v3-turbo model,
 * and caches the transcript in the database.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { execFile } from "child_process";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";

const bodySchema = z.object({
  videoId: z.string().min(1, "videoId is required"),
});

export async function POST(req: NextRequest) {
  const { error: authError, userId } = await requireSession();
  if (authError) return authError;

  const rl = await checkRateLimit(`transcribe:${userId}`, { maxRequests: 20, windowSec: 3600 });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Transcription rate limit reached. Try again later." }, { status: 429 });
  }

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "GROQ_API_KEY is not configured" },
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

  // Look up the video record (PublicCreatorVideos are shared inspiration content, not user-owned)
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

  // Download the video — try mediaUrl first, fall back to yt-dlp resolution
  let downloadUrl = video.mediaUrl || "";
  let videoBuffer: ArrayBuffer | null = null;

  // Attempt direct download if we have a mediaUrl
  if (downloadUrl) {
    try {
      const videoResponse = await fetch(downloadUrl, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        },
        redirect: "follow",
      });

      const contentType = videoResponse.headers.get("content-type") || "";
      if (videoResponse.ok && !contentType.includes("text/html")) {
        videoBuffer = await videoResponse.arrayBuffer();
      }
    } catch {
      // Direct download failed — will try yt-dlp below
    }
  }

  // If no mediaUrl or direct download failed/returned HTML, resolve via yt-dlp
  if (!videoBuffer && video.postUrl) {
    try {
      const resolvedUrl = await resolveVideoUrl(video.postUrl);
      if (resolvedUrl) {
        const videoResponse = await fetch(resolvedUrl, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          },
          redirect: "follow",
        });

        if (videoResponse.ok) {
          videoBuffer = await videoResponse.arrayBuffer();

          // Cache the resolved mediaUrl for future transcriptions
          await prisma.publicCreatorVideo
            .update({ where: { id: videoId }, data: { mediaUrl: resolvedUrl } })
            .catch(() => {});
        }
      }
    } catch {
      // yt-dlp resolution failed
    }
  }

  if (!videoBuffer) {
    return NextResponse.json(
      { error: "Could not download the video for transcription. The video URL may be expired or inaccessible." },
      { status: 502 },
    );
  }

  // Send to Groq Whisper API
  try {
    const formData = new FormData();
    formData.append(
      "file",
      new Blob([videoBuffer], { type: "video/mp4" }),
      "video.mp4"
    );
    formData.append("model", "whisper-large-v3-turbo");
    formData.append("response_format", "verbose_json");

    const groqResponse = await fetch(
      "https://api.groq.com/openai/v1/audio/transcriptions",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: formData,
      }
    );

    if (!groqResponse.ok) {
      const errText = await groqResponse.text();
      console.error(
        `[transcribe] Groq error for video ${videoId}: ${groqResponse.status} ${errText}`
      );
      return NextResponse.json(
        { error: `Transcription service error (${groqResponse.status})` },
        { status: 502 },
      );
    }

    const groqData = await groqResponse.json();
    const transcript: string = groqData?.text ?? "";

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

/**
 * Use yt-dlp to resolve the direct video download URL from a post URL.
 * Works for TikTok and Instagram public video pages.
 */
function resolveVideoUrl(postUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "yt-dlp",
      ["--get-url", "--no-warnings", "--no-playlist", postUrl],
      { timeout: 30_000 },
      (err, stdout) => {
        if (err || !stdout.trim()) {
          return resolve(null);
        }
        // yt-dlp may return multiple URLs (video + audio); take the first
        const firstUrl = stdout.trim().split("\n")[0];
        resolve(firstUrl || null);
      },
    );
  });
}
