/**
 * OpenAI helpers for the Inspiration Creators v2 pipeline — embeddings
 * (text-embedding-3-small, 1536-dim) and Whisper transcription.
 *
 * Implemented with plain `fetch` against the REST API rather than adding the
 * `openai` SDK — keeps the dependency surface small (the project already does
 * this for other vendors). Node 22's native fetch / FormData / Blob are used.
 *
 * Every function fails gracefully when OPENAI_API_KEY is missing: callers in
 * the enrichment worker treat a null return as "skip this step".
 */

export const EMBEDDING_MODEL = "text-embedding-3-small";
export const EMBEDDING_DIMENSIONS = 1536;
const WHISPER_MODEL = "whisper-1";
const OPENAI_BASE = "https://api.openai.com/v1";

/** True when an OpenAI key is configured. */
export function hasOpenAIKey(): boolean {
  return Boolean(process.env.OPENAI_API_KEY?.trim());
}

function apiKey(): string | null {
  return process.env.OPENAI_API_KEY?.trim() || null;
}

/**
 * Embed a single text string. Returns a 1536-float vector, or `null` when
 * no API key is configured or the input is empty.
 *
 * @throws on a non-2xx API response (caller decides whether to swallow).
 */
export async function embedText(text: string): Promise<number[] | null> {
  const key = apiKey();
  if (!key) return null;

  const input = text.trim();
  if (!input) return null;

  // OpenAI caps embedding input at ~8191 tokens. Truncate generously by
  // characters (~4 chars/token) to stay well under the limit.
  const truncated = input.slice(0, 30_000);

  const res = await fetch(`${OPENAI_BASE}/embeddings`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ model: EMBEDDING_MODEL, input: truncated }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`OpenAI embeddings ${res.status}: ${detail.slice(0, 300)}`);
  }

  const json = (await res.json()) as {
    data?: Array<{ embedding?: number[] }>;
  };
  const vector = json.data?.[0]?.embedding;
  if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `OpenAI embeddings returned an unexpected vector (len=${vector?.length ?? 0})`,
    );
  }
  return vector;
}

/**
 * Transcribe a remote video/audio URL via Whisper. Downloads the media first
 * (Whisper needs a file upload, not a URL), then posts it as multipart form.
 *
 * Returns the transcript text, or `null` when there's no API key, no media
 * URL, the download fails, or the file is too large. Never throws on a
 * recoverable problem — enrichment is best-effort.
 */
export async function transcribeFromUrl(
  mediaUrl: string | null | undefined,
): Promise<string | null> {
  const key = apiKey();
  if (!key || !mediaUrl) return null;

  let mediaBlob: Blob;
  try {
    const mediaRes = await fetch(mediaUrl, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; RippleUGC/1.0)" },
      signal: AbortSignal.timeout(60_000),
    });
    if (!mediaRes.ok) {
      console.warn(`[openai] media download failed: ${mediaRes.status}`);
      return null;
    }
    const buf = Buffer.from(await mediaRes.arrayBuffer());
    // Whisper's hard limit is 25MB. Skip oversized media rather than 413.
    if (buf.length === 0 || buf.length > 25 * 1024 * 1024) {
      console.warn(`[openai] media skipped (size=${buf.length} bytes)`);
      return null;
    }
    mediaBlob = new Blob([buf], { type: "video/mp4" });
  } catch (err) {
    console.warn(
      "[openai] media download error:",
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }

  try {
    const form = new FormData();
    form.append("file", mediaBlob, "clip.mp4");
    form.append("model", WHISPER_MODEL);
    form.append("response_format", "text");

    const res = await fetch(`${OPENAI_BASE}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(120_000),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.warn(`[openai] whisper ${res.status}: ${detail.slice(0, 200)}`);
      return null;
    }

    const text = (await res.text()).trim();
    return text || null;
  } catch (err) {
    console.warn(
      "[openai] whisper error:",
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}
