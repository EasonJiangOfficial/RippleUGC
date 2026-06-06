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
    const response = await fetch(url, {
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

  // Persist the transcript (and cache the freshly-resolved mediaUrl, if any) so
  // future polls short-circuit. This is NOT best-effort: the polling client
  // only ever reads the transcript back from the DB, so a transcript that
  // fails to persist is invisible to it. Letting the write throw fails the
  // BullMQ job (retry + alert) instead of silently producing a transcript no
  // one can see. The transcript is returned only after a successful write.
  await prisma.publicCreatorVideo.update({
    where: { id: videoId },
    data: {
      transcript,
      ...(resolvedMediaUrl ? { mediaUrl: resolvedMediaUrl } : {}),
    },
  });

  return transcript;
}
