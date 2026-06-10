/**
 * Transcribe-by-URL helper for the Inspiration Creators v2 pipeline and the
 * post-detail "Transcribe my video" route.
 *
 * Backed by Groq's OpenAI-compatible transcriptions endpoint via the shared
 * low-level caller in lib/groq-transcription.ts, using the `url` form
 * parameter — Groq fetches the media itself, so there is no need to download
 * the bytes first (serverless-safe, and exempt from the direct-upload size
 * cap). The worker's file-upload path (lib/transcription.ts) shares the same
 * request/auth/error code.
 *
 * Fails gracefully when GROQ_API_KEY is missing: callers treat a `null`
 * return as "skip transcription" (caption-only enrichment).
 */
import { hasGroqKey, requestGroqTranscription } from "@/lib/groq-transcription";

/** Hard cap on how long a single transcription request may run. */
const TRANSCRIBE_TIMEOUT_MS = 120_000;

/** True when an ASR (speech-to-text) key is configured. */
export function hasAsrKey(): boolean {
  return hasGroqKey();
}

/**
 * Transcribe a remote video/audio URL via Groq. Groq fetches the media
 * itself, so we only POST the URL — no local download.
 *
 * Returns the transcript text, or `null` when there's no API key, no media
 * URL, or the API returns nothing usable. Never throws on a recoverable
 * problem — enrichment is best-effort.
 */
export async function transcribeFromUrl(
  mediaUrl: string | null | undefined,
): Promise<string | null> {
  if (!hasAsrKey()) return null;

  const url = mediaUrl?.trim();
  if (!url) return null;

  // Reject anything that is not a plain http(s) URL — Groq only fetches
  // those, and this keeps an unexpected value out of the request body.
  if (!/^https?:\/\//i.test(url)) {
    console.warn(
      "[transcribe] media URL is not http(s) — skipping transcription",
    );
    return null;
  }

  try {
    const transcript = await requestGroqTranscription(
      { url },
      { signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS) },
    );
    return transcript.trim() || null;
  } catch (err) {
    // Missing key is pre-checked above; everything else (HTTP error, empty
    // transcript, network failure, timeout) is recoverable → null.
    console.warn(
      "[transcribe] transcription error:",
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}
