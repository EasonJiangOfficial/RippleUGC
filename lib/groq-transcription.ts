/**
 * Low-level Groq speech-to-text caller — the single place that talks to
 * Groq's OpenAI-compatible transcriptions endpoint.
 *
 * Two call shapes share this code:
 *   - file upload (`file`) — the worker's heavy path (lib/transcription.ts)
 *     posts downloaded media bytes as multipart form-data.
 *   - remote URL (`url`) — the serverless-safe path
 *     (lib/inspiration/transcribe.ts): Groq fetches the media itself, so no
 *     local download is needed. Also the only option for payloads above the
 *     direct-upload size cap (25 MB free tier).
 *
 * REST shape (verified against console.groq.com/docs/speech-to-text):
 *   POST https://api.groq.com/openai/v1/audio/transcriptions
 *   Authorization: Bearer <GROQ_API_KEY>
 *   multipart/form-data: file=<blob> OR url=<https url>; model; response_format
 *   transcript at: response.text; audio length at: response.duration (seconds,
 *   present because we request `verbose_json`)
 *
 * Implemented with plain `fetch` against the REST API rather than adding the
 * `groq-sdk` dependency — keeps the dependency surface small (the project
 * already does this for OpenAI and other vendors).
 *
 * Throws on a missing key / non-ok response / empty transcript — each caller
 * decides whether that's fatal (worker file path → BullMQ retry + alert) or
 * recoverable (URL path catches and returns null). Error messages carry the
 * HTTP status + response body only — NEVER the API key.
 */
import { meterUsage } from "@/lib/usage/meter";
import { systemAttributionKey, userAttributionKey } from "@/lib/usage/attribution";
import {
  filterHallucinatedSegments,
  type AsrSegment,
} from "@/lib/asr/hallucination-filter";

/** Groq Whisper model used for transcription (fast tier, $0.04/audio-hour). */
export const GROQ_WHISPER_MODEL = "whisper-large-v3-turbo";

/** Groq's OpenAI-compatible transcriptions endpoint. */
export const GROQ_TRANSCRIPTIONS_URL =
  "https://api.groq.com/openai/v1/audio/transcriptions";

/**
 * Largest media we upload to Groq as-is. Groq's file-upload cap on this
 * account is 25 MB: measured 2026-10-13, a 31.9 MB mp4 was reset mid-upload
 * (`ERR_HTTP2_STREAM_ERROR`, NGHTTP2_ENHANCE_YOUR_CALM) and a 92 MB one the
 * same way, while 19.9 MB returned 200. A reset also poisons the HTTP/2
 * session: the NEXT upload on it failed the same way even at 19.9 MB. 1 MB
 * under the cap leaves room for the multipart envelope. Anything bigger has
 * its audio extracted first (worker only, lib/asr/extract-audio.ts).
 */
export const ASR_DIRECT_UPLOAD_MAX_BYTES = 24 * 1024 * 1024;

/** True when media of this size must have its audio extracted before upload. */
export function needsAudioExtraction(sizeBytes: number): boolean {
  return sizeBytes > ASR_DIRECT_UPLOAD_MAX_BYTES;
}

/** True when a Groq API key is configured. */
export function hasGroqKey(): boolean {
  return Boolean(process.env.GROQ_API_KEY?.trim());
}

/** Either uploaded bytes or a remote URL Groq fetches itself. */
export type GroqTranscriptionSource =
  | { file: Blob; filename: string }
  | { url: string };

/**
 * The transcript text plus the audio length Groq reports for it.
 *
 * `durationSec` is the top-level `duration` field of Groq's `verbose_json`
 * response (audio length in seconds — Groq's transcriptions endpoint is
 * OpenAI-compatible and mirrors OpenAI's `TranscriptionVerbose` schema).
 * `null` when the field is absent or not a usable non-negative number, so a
 * schema surprise degrades to "unknown length" rather than a wrong value.
 * The daily ASR budget uses this to count REAL transcribed minutes.
 */
export interface GroqTranscriptionResult {
  text: string;
  durationSec: number | null;
}

/**
 * Thrown when Groq successfully fetched + PROCESSED the audio but returned an
 * empty transcript (a genuinely silent clip / no-speech). It is NOT a fetch or
 * transport failure — Groq ran ASR on real audio — so the audio minutes are
 * REAL and must still be booked against the daily ASR budget (F3). The carried
 * {@link durationSec} is Groq's reported audio length (or `null` when Groq
 * omitted it), which the URL-path caller unpacks to reconcile the reservation
 * instead of refunding it.
 *
 * The `message` is deliberately kept identical to the previous plain-`Error`
 * text ("No transcript could be extracted from the audio") so every existing
 * consumer that matches on it still behaves the same: the worker file-upload
 * path (lib/transcription.ts) still throws → BullMQ retry + alert; the URL
 * helper (lib/inspiration/transcribe.ts) still classifies it as `empty`; and
 * `isMediaFetchError` still excludes it (it is not a media-fetch error).
 */
export class EmptyTranscriptError extends Error {
  readonly durationSec: number | null;
  constructor(durationSec: number | null) {
    super("No transcript could be extracted from the audio");
    this.name = "EmptyTranscriptError";
    this.durationSec = durationSec;
  }
}

/**
 * Audio seconds Groq PROCESSED before a transcription failed, so the daily
 * budget books real minutes instead of refunding them:
 *   - {@link EmptyTranscriptError}: Groq ran the whole clip and found no
 *     speech, or the invented-text filter left nothing — its duration;
 *   - a long-media failure on piece N: the summed duration of the pieces
 *     before it (`processedSec`, set by lib/asr/extract-audio.ts).
 * 0 when Groq processed nothing (or did not say how much): release instead.
 */
export function processedAudioSeconds(err: unknown): number {
  const sec =
    err instanceof EmptyTranscriptError
      ? err.durationSec
      : (err as { processedSec?: unknown } | null | undefined)?.processedSec;
  return typeof sec === "number" && Number.isFinite(sec) && sec > 0 ? sec : 0;
}

/**
 * Coerce Groq's top-level `duration` to a finite, non-negative number of
 * seconds, or `null` for anything unusable (missing / null / NaN / negative /
 * non-numeric). Defensive: the budget must never book a bogus figure.
 */
function coerceDurationSec(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  return null;
}

/**
 * POST one transcription request to Groq and return the transcript text plus
 * the audio length Groq reports (see {@link GroqTranscriptionResult}).
 *
 * Throws on a missing API key, a non-ok response, or an empty transcript so
 * callers can surface a clear failure (route → 5xx/422, worker → retry +
 * alert, URL helper → catch + null).
 */
export async function requestGroqTranscription(
  source: GroqTranscriptionSource,
  opts: {
    signal?: AbortSignal;
    /**
     * Cost-dashboard attribution reason for the "system:<reason>" key used
     * when `userId` is not given (both current callers are background
     * enrichment work, never a single user's own action — see
     * lib/transcription.ts / lib/inspiration/transcribe.ts). Defaults to a
     * generic reason so a caller that forgets to pass one still books
     * SOMEWHERE observable rather than silently going unmetered.
     */
    attributionReason?: string;
    /** Set when this transcription IS directly attributable to one user. */
    userId?: string;
  } = {},
): Promise<GroqTranscriptionResult> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not configured");
  }

  // Captured BEFORE the provider call (cost-dashboard meter.ts contract).
  const occurredAt = new Date();

  const formData = new FormData();
  if ("url" in source) {
    formData.append("url", source.url);
  } else {
    formData.append("file", source.file, source.filename);
  }
  formData.append("model", GROQ_WHISPER_MODEL);
  formData.append("response_format", "verbose_json");
  // Greedy decoding: no sampled guesses over music or silence.
  formData.append("temperature", "0");
  // No `timestamp_granularities[]`: verbose_json already returns the
  // segments the invented-text filter below reads (measured 2026-10-13 with
  // no granularity sent). Word timestamps were tried and dropped: on the
  // measured invented text they ran 0.02 s to 21.8 s per word, so they
  // separated nothing, and they add ~200 KB per 15 minutes of audio.

  const groqResponse = await fetch(GROQ_TRANSCRIPTIONS_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: formData,
    signal: opts.signal,
  });

  if (!groqResponse.ok) {
    const errText = await groqResponse.text().catch(() => "");
    // Attach the real HTTP status STRUCTURALLY (not just baked into the
    // message string) so lib/inspiration/enrich-error-classifier.ts's typed
    // guard can classify transient-vs-terminal from the object shape instead
    // of message-text pattern matching (#66 anti-strand hardening).
    throw Object.assign(
      new Error(
        `Transcription service error (${groqResponse.status})${
          errText ? `: ${errText}` : ""
        }`,
      ),
      { status: groqResponse.status },
    );
  }

  const groqData = (await groqResponse.json()) as {
    text?: string;
    duration?: unknown;
    segments?: AsrSegment[];
  };
  const durationSec = coerceDurationSec(groqData?.duration);

  // Meter real ASR spend — Groq PROCESSED the audio (we got a 2xx + a
  // duration) regardless of whether a transcript came back, so this must run
  // BEFORE the empty-transcript branch below (F3: silent clips are still
  // real, billable audio seconds). Skipped only when Groq omitted a usable
  // duration — we never fabricate a quantity.
  if (durationSec !== null && durationSec > 0) {
    const attributionKey = opts.userId
      ? userAttributionKey(opts.userId)
      : systemAttributionKey(opts.attributionReason ?? "groq-transcription");
    await meterUsage({
      attributionKey,
      userId: opts.userId ?? null,
      occurredAt,
      provider: "groq",
      operation: "asr",
      model: GROQ_WHISPER_MODEL,
      unit: "audio_second",
      quantity: Math.ceil(durationSec),
      estimatedQty: false,
    });
  }

  // Drop text Whisper invented over music/silence (see
  // lib/asr/hallucination-filter.ts for the measurements). Every Groq caller
  // goes through here, so this is the one place the rule lives. A response
  // without segments keeps its text untouched.
  const filtered = filterHallucinatedSegments(
    groqData?.segments,
    groqData?.text ?? "",
  );
  if (filtered.dropped.length > 0) {
    console.log(
      `[asr] dropped ${filtered.dropped.length} of ${filtered.segmentCount} ` +
        `segments as not spoken: ${JSON.stringify(
          filtered.dropped.map((d) => `${d.reason}@${d.start.toFixed(1)}s`),
        )}`,
    );
  }
  const transcript = filtered.text;
  if (!transcript.trim()) {
    // Groq PROCESSED the audio (verbose_json returned a duration) but found no
    // speech — carry that real duration on the throw (F3) so the URL caller can
    // book the minutes instead of refunding them. Same message as before, so
    // every existing catcher/matcher is unaffected.
    throw new EmptyTranscriptError(durationSec);
  }
  return { text: transcript, durationSec };
}

/**
 * Join per-chunk transcripts of one long recording, in order. Durations add
 * up so the budget is reconciled ONCE with the real total; a chunk whose
 * duration Groq omitted contributes nothing, and all-unknown stays `null`
 * (never a fabricated figure). An empty chunk (`text: ""`, e.g. a music
 * break) is skipped, not an error; all-empty is the caller's
 * EmptyTranscriptError.
 */
export function joinChunkTranscripts(
  chunks: readonly GroqTranscriptionResult[],
): GroqTranscriptionResult {
  const text = chunks
    .map((c) => c.text.trim())
    .filter(Boolean)
    .join(" ");
  const known = chunks
    .map((c) => c.durationSec)
    .filter((d): d is number => typeof d === "number");
  return {
    text,
    durationSec: known.length ? known.reduce((a, b) => a + b, 0) : null,
  };
}
