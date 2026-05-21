/**
 * Deepgram speech-to-text helper for the Inspiration Creators v2 pipeline.
 *
 * Replaces OpenAI Whisper for transcription. Deepgram accepts a remote media
 * URL directly — POST `{"url":"<mediaUrl>"}` as JSON — so there is no need to
 * download the media first (Whisper required a multipart file upload).
 *
 * REST shape (verified against developers.deepgram.com):
 *   POST https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true
 *   Authorization: Token <DEEPGRAM_API_KEY>
 *   Content-Type:  application/json
 *   body: {"url":"<mediaUrl>"}
 *   transcript at: results.channels[0].alternatives[0].transcript
 *
 * Implemented with plain `fetch` against the REST API rather than adding the
 * `@deepgram/sdk` dependency — keeps the dependency surface small (the project
 * already does this for OpenAI and other vendors).
 *
 * Fails gracefully when DEEPGRAM_API_KEY is missing: the enrichment worker
 * treats a `null` return as "skip transcription" (caption-only enrichment).
 */

/** Deepgram speech-to-text model — current recommended general model. */
const DEEPGRAM_MODEL = "nova-3";
const DEEPGRAM_LISTEN_URL = "https://api.deepgram.com/v1/listen";

/** True when a Deepgram key is configured. */
export function hasDeepgramKey(): boolean {
  return Boolean(process.env.DEEPGRAM_API_KEY?.trim());
}

function apiKey(): string | null {
  return process.env.DEEPGRAM_API_KEY?.trim() || null;
}

/**
 * Transcribe a remote video/audio URL via Deepgram. Deepgram fetches the media
 * itself, so we only POST the URL — no local download.
 *
 * Returns the transcript text, or `null` when there's no API key, no media
 * URL, or the API returns nothing usable. Never throws on a recoverable
 * problem — enrichment is best-effort.
 */
export async function transcribeFromUrl(
  mediaUrl: string | null | undefined,
): Promise<string | null> {
  const key = apiKey();
  if (!key) return null;

  const url = mediaUrl?.trim();
  if (!url) return null;

  // Reject anything that is not a plain http(s) URL — Deepgram only fetches
  // those, and this keeps an unexpected value out of the request body.
  if (!/^https?:\/\//i.test(url)) {
    console.warn("[deepgram] media URL is not http(s) — skipping transcription");
    return null;
  }

  const endpoint = `${DEEPGRAM_LISTEN_URL}?model=${encodeURIComponent(
    DEEPGRAM_MODEL,
  )}&smart_format=true`;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Token ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(120_000),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.warn(`[deepgram] listen ${res.status}: ${detail.slice(0, 200)}`);
      return null;
    }

    const json = (await res.json()) as {
      results?: {
        channels?: Array<{
          alternatives?: Array<{ transcript?: string }>;
        }>;
      };
    };

    const transcript =
      json.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim();
    return transcript || null;
  } catch (err) {
    console.warn(
      "[deepgram] transcription error:",
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}
