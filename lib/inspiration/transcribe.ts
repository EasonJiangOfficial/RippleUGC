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
import {
  hasGroqKey,
  requestGroqTranscription,
  EmptyTranscriptError,
} from "@/lib/groq-transcription";
import { isMediaFetchError } from "./media-fetch-error";

/** Hard cap on how long a single transcription request may run. */
const TRANSCRIBE_TIMEOUT_MS = 120_000;

/** True when an ASR (speech-to-text) key is configured. */
export function hasAsrKey(): boolean {
  return hasGroqKey();
}

/**
 * Structured result of a transcription attempt — lets callers that care WHY a
 * transcript is missing (specifically the re-scrape-on-stale-URL recovery path)
 * distinguish an expired/blocked media URL from a rate-limit, a no-speech clip,
 * or a missing key. `transcribeFromUrl` collapses all of these to `null` for the
 * many callers that only want the text.
 *
 *  - `ok`               → a usable transcript. `durationSec` carries Groq's
 *                          reported audio length (seconds) when known, so the
 *                          daily ASR budget can reconcile to real minutes;
 *                          `null`/absent when Groq didn't report it.
 *  - `skipped`          → no key / no URL / non-http URL — no request was made.
 *  - `empty`            → the media WAS fetched + PROCESSED but yielded no
 *                          speech. `durationSec` carries Groq's reported audio
 *                          length (F3) — those minutes are REAL ASR spend, so a
 *                          metered caller reconciles/keeps the reservation
 *                          rather than refunding it; `null`/absent when Groq
 *                          didn't report a duration.
 *  - `media-unfetchable`→ the remote media URL could not be fetched (expired /
 *                          forbidden signed CDN URL) — a re-scrape can fix it.
 *  - `error`            → any other recoverable failure (rate-limit, quota,
 *                          timeout, 5xx, network) — retry the SAME url later,
 *                          never a re-scrape.
 */
export type TranscriptionOutcome =
  | { status: "ok"; transcript: string; durationSec?: number | null }
  | { status: "skipped"; reason: string }
  | { status: "empty"; durationSec?: number | null }
  | { status: "media-unfetchable"; message: string }
  | { status: "error"; message: string };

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
  const outcome = await transcribeFromUrlWithOutcome(mediaUrl);
  return outcome.status === "ok" ? outcome.transcript : null;
}

/**
 * Like {@link transcribeFromUrl} but returns the structured
 * {@link TranscriptionOutcome} so a caller can react to a stale-media-URL
 * failure (re-scrape + retry) without re-running the request to learn WHY it
 * failed. Same never-throws-on-recoverable contract: every failure resolves to
 * a discriminated result, never a throw.
 */
export async function transcribeFromUrlWithOutcome(
  mediaUrl: string | null | undefined,
): Promise<TranscriptionOutcome> {
  if (!hasAsrKey()) return { status: "skipped", reason: "no-asr-key" };

  const url = mediaUrl?.trim();
  if (!url) return { status: "skipped", reason: "no-media-url" };

  // Reject anything that is not a plain http(s) URL — Groq only fetches
  // those, and this keeps an unexpected value out of the request body.
  if (!/^https?:\/\//i.test(url)) {
    console.warn(
      "[transcribe] media URL is not http(s) — skipping transcription",
    );
    return { status: "skipped", reason: "non-http-url" };
  }

  try {
    const { text, durationSec } = await requestGroqTranscription(
      { url },
      {
        signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
        attributionReason: "inspiration-transcription",
      },
    );
    const trimmed = text.trim();
    // Whitespace-only text still PROCESSED audio, so carry Groq's duration on
    // the empty outcome (F3) — those minutes are real, and a metered caller
    // reconciles instead of refunding.
    return trimmed
      ? { status: "ok", transcript: trimmed, durationSec }
      : { status: "empty", durationSec };
  } catch (err) {
    // Missing key is pre-checked above; everything else (HTTP error, empty
    // transcript, network failure, timeout) is recoverable. Classify the
    // failure so the caller can decide whether a re-scrape is warranted.
    // requestGroqTranscription throws EmptyTranscriptError when the media was
    // fetched + PROCESSED but produced no text — that's "no speech", not a
    // fetch failure, and it carries Groq's reported duration so the minutes are
    // still booked (F3).
    if (err instanceof EmptyTranscriptError) {
      return { status: "empty", durationSec: err.durationSec };
    }
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[transcribe] transcription error:", message);
    // Defensive fallback: any other path that surfaces the same sentinel text
    // (without a duration) is still classified empty.
    if (/no transcript could be extracted/i.test(message)) {
      return { status: "empty" };
    }
    if (isMediaFetchError(message)) {
      return { status: "media-unfetchable", message };
    }
    return { status: "error", message };
  }
}
