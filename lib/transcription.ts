/**
 * Shared transcription logic for PublicCreatorVideo rows.
 *
 * Split out of app/api/transcribe/route.ts so the HEAVY path — resolving a
 * pasted-link's direct media URL via the `yt-dlp` binary, downloading the
 * video, and sending it to Groq Whisper — can run on the Railway SCRAPE
 * worker (which installs yt-dlp) instead of on Vercel serverless (which has
 * no yt-dlp binary, so pasted-link refs with mediaUrl=null always failed).
 *
 * The Next.js route keeps only the inline fast path (a working mediaUrl that
 * downloads to real bytes on Vercel) and otherwise enqueues a worker job that
 * calls transcribeFromMedia(videoId) here.
 */
import { execFile } from "child_process";
import { prisma } from "@/lib/prisma";

/**
 * Browser-like UA so platform CDNs return the actual media bytes rather than
 * a bot-challenge HTML page. Shared by every download in this module.
 */
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/** Groq Whisper model used for transcription (free tier). */
const GROQ_WHISPER_MODEL = "whisper-large-v3-turbo";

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
 * Exported so the Next.js inline fast path can reuse the exact same
 * "downloads to real bytes" test the worker uses.
 */
export async function downloadMediaBytes(
  url: string,
): Promise<ArrayBuffer | null> {
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": BROWSER_USER_AGENT },
      redirect: "follow",
    });
    const contentType = response.headers.get("content-type") || "";
    if (!response.ok || contentType.includes("text/html")) {
      return null;
    }
    return await response.arrayBuffer();
  } catch {
    // Network error / DNS failure / expired URL — treat as "no bytes".
    return null;
  }
}

/**
 * Send video bytes to Groq's Whisper API and return the transcript text.
 *
 * Throws on a missing API key, a non-ok Groq response, or an empty
 * transcript so callers can surface a clear failure (route → 5xx/422,
 * worker → BullMQ retry + alert).
 */
export async function transcribeBufferWithGroq(
  videoBuffer: ArrayBuffer,
): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not configured");
  }

  const formData = new FormData();
  formData.append(
    "file",
    new Blob([videoBuffer], { type: "video/mp4" }),
    "video.mp4",
  );
  formData.append("model", GROQ_WHISPER_MODEL);
  formData.append("response_format", "verbose_json");

  const groqResponse = await fetch(
    "https://api.groq.com/openai/v1/audio/transcriptions",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: formData,
    },
  );

  if (!groqResponse.ok) {
    const errText = await groqResponse.text().catch(() => "");
    throw new Error(
      `Transcription service error (${groqResponse.status})${
        errText ? `: ${errText}` : ""
      }`,
    );
  }

  const groqData = await groqResponse.json();
  const transcript: string = groqData?.text ?? "";
  if (!transcript) {
    throw new Error("No transcript could be extracted from the audio");
  }
  return transcript;
}

/**
 * The HEAVY transcription path — runs ON THE WORKER (which has yt-dlp).
 *
 * 1. Load the PublicCreatorVideo. Missing row → throw (404-equivalent).
 * 2. Cached transcript → short-circuit, return it.
 * 3. Resolve media: use mediaUrl if it downloads to real (non-HTML) bytes;
 *    otherwise resolve the direct URL from postUrl via yt-dlp and download.
 * 4. Send bytes to Groq Whisper.
 * 5. Persist the transcript (and cache the resolved mediaUrl) on the row.
 *
 * Returns the transcript, or throws on any hard failure (no media, download
 * failure, Groq error). The worker wrapper turns a throw into a BullMQ retry
 * + alert; the next POST poll then sees either the cached transcript (200) or
 * another processing window.
 */
export async function transcribeFromMedia(videoId: string): Promise<string> {
  const video = await prisma.publicCreatorVideo.findUnique({
    where: { id: videoId },
    select: { mediaUrl: true, postUrl: true, transcript: true },
  });

  if (!video) {
    throw new Error(`Video not found: ${videoId}`);
  }

  // Cached transcript — nothing to do.
  if (video.transcript) {
    return video.transcript;
  }

  let videoBuffer: ArrayBuffer | null = null;
  let resolvedMediaUrl: string | null = null;

  // 1) Try the stored mediaUrl directly — only accept real media bytes.
  if (video.mediaUrl) {
    videoBuffer = await downloadMediaBytes(video.mediaUrl);
  }

  // 2) Fall back to resolving the direct URL from the post page via yt-dlp.
  if (!videoBuffer && video.postUrl) {
    const resolvedUrl = await resolveVideoUrl(video.postUrl);
    if (resolvedUrl) {
      videoBuffer = await downloadMediaBytes(resolvedUrl);
      if (videoBuffer) {
        resolvedMediaUrl = resolvedUrl;
      }
    }
  }

  if (!videoBuffer) {
    throw new Error(
      "Could not download the video for transcription. The video URL may be expired or inaccessible.",
    );
  }

  const transcript = await transcribeBufferWithGroq(videoBuffer);

  // Persist the transcript and cache the resolved mediaUrl (if we resolved a
  // fresh one) so future transcriptions short-circuit. Best-effort — the
  // transcript is still returned even if the write fails.
  await prisma.publicCreatorVideo
    .update({
      where: { id: videoId },
      data: {
        transcript,
        ...(resolvedMediaUrl ? { mediaUrl: resolvedMediaUrl } : {}),
      },
    })
    .catch(() => {
      // Non-critical — caller still gets the transcript.
    });

  return transcript;
}
