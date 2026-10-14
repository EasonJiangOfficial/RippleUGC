/**
 * F3 — lib/groq-transcription.ts EmptyTranscriptError.
 *
 * When Groq PROCESSES the audio but returns no text (a genuinely silent clip),
 * the low-level caller must throw an EmptyTranscriptError that CARRIES Groq's
 * reported audio length — those minutes are real ASR spend — while keeping the
 * exact same message string, so every existing consumer still behaves the same:
 *   - the URL helper classifies it `empty` (+ now recovers the duration);
 *   - the worker file-upload path (transcribeBufferWithGroq) still THROWS →
 *     BullMQ retry + alert;
 *   - isMediaFetchError still excludes it (it is not a media-fetch error).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  requestGroqTranscription,
  EmptyTranscriptError,
} from "@/lib/groq-transcription";
import {
  transcribeBufferWithGroq,
  transcribeBufferWithGroqDetailed,
} from "@/lib/transcription";
import { isMediaFetchError } from "@/lib/inspiration/media-fetch-error";
import fixtures from "@/lib/asr/__tests__/fixtures/groq-segments.json";

const ORIGINAL_KEY = process.env.GROQ_API_KEY;

beforeEach(() => {
  vi.restoreAllMocks();
  process.env.GROQ_API_KEY = "gsk_unit_test";
});
afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = ORIGINAL_KEY;
});

function mockFetch(body: unknown, status = 200) {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify(body), { status }),
  );
}

describe("requestGroqTranscription — EmptyTranscriptError (F3)", () => {
  it("throws EmptyTranscriptError carrying Groq's reported duration on empty text", async () => {
    mockFetch({ text: "", duration: 90 });
    await expect(
      requestGroqTranscription({ url: "https://cdn/clip.mp4" }),
    ).rejects.toMatchObject({
      name: "EmptyTranscriptError",
      durationSec: 90,
    });
  });

  it("the thrown error is a real Error subclass with the UNCHANGED sentinel message", async () => {
    mockFetch({ text: "", duration: 90 });
    let caught: unknown;
    try {
      await requestGroqTranscription({ url: "https://cdn/clip.mp4" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(EmptyTranscriptError);
    expect(caught).toBeInstanceOf(Error); // so it still propagates as a throw
    expect((caught as Error).message).toBe(
      "No transcript could be extracted from the audio",
    );
    // The message must NOT be misread as a media-fetch error (no re-scrape).
    expect(isMediaFetchError((caught as Error).message)).toBe(false);
  });

  it("carries durationSec null when Groq omitted the duration", async () => {
    mockFetch({ text: "" });
    await expect(
      requestGroqTranscription({ url: "https://cdn/clip.mp4" }),
    ).rejects.toMatchObject({ name: "EmptyTranscriptError", durationSec: null });
  });

  it("returns { text, durationSec } on a real transcript (unchanged happy path)", async () => {
    mockFetch({ text: "hello", duration: 12 });
    await expect(
      requestGroqTranscription({ url: "https://cdn/clip.mp4" }),
    ).resolves.toEqual({ text: "hello", durationSec: 12 });
  });
});

describe("transcribeBufferWithGroq — worker file-upload path still throws on empty (F3 contract preserved)", () => {
  it("propagates EmptyTranscriptError so the BullMQ job retries + alerts", async () => {
    mockFetch({ text: "", duration: 45 });
    await expect(
      transcribeBufferWithGroq(new ArrayBuffer(8)),
    ).rejects.toBeInstanceOf(EmptyTranscriptError);
  });

  it("returns the transcript text on success (unchanged)", async () => {
    mockFetch({ text: "worker transcript", duration: 30 });
    await expect(transcribeBufferWithGroq(new ArrayBuffer(8))).resolves.toBe(
      "worker transcript",
    );
  });
});

describe("transcribeBufferWithGroqDetailed — F5: carries the REAL duration for budget reconciliation", () => {
  it("returns { text, durationSec } from Groq's reported duration", async () => {
    mockFetch({ text: "worker transcript", duration: 137 });
    await expect(
      transcribeBufferWithGroqDetailed(new ArrayBuffer(8)),
    ).resolves.toEqual({ text: "worker transcript", durationSec: 137 });
  });

  it("durationSec is null when Groq omits the duration (never fabricated)", async () => {
    mockFetch({ text: "worker transcript" });
    await expect(
      transcribeBufferWithGroqDetailed(new ArrayBuffer(8)),
    ).resolves.toEqual({ text: "worker transcript", durationSec: null });
  });

  it("still throws EmptyTranscriptError on empty text (same contract as transcribeBufferWithGroq)", async () => {
    mockFetch({ text: "", duration: 45 });
    await expect(
      transcribeBufferWithGroqDetailed(new ArrayBuffer(8)),
    ).rejects.toBeInstanceOf(EmptyTranscriptError);
  });
});

/**
 * 2026-10-13, owner: "sometimes it ads onto the script and freestyles". The
 * request now asks for greedy decoding + timestamps, and the invented-text
 * filter runs here — the one function every Groq caller (worker upload,
 * route inline upload, URL path) goes through. Fixtures are real responses.
 */
describe("requestGroqTranscription — no freestyle", () => {
  it("asks Groq for temperature 0 on verbose_json, and no word timestamps (the filter reads segments only)", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ text: "hi", duration: 2 })));
    await requestGroqTranscription({ url: "https://cdn/clip.mp4" });
    const form = spy.mock.calls[0][1]!.body as FormData;
    expect(form.get("response_format")).toBe("verbose_json");
    expect(form.get("temperature")).toBe("0");
    // Moved 2026-10-13 (same day): word + segment granularities were sent;
    // the filter never read the words, so they are no longer requested.
    expect(form.getAll("timestamp_granularities[]")).toEqual([]);
  });

  it("drops the 'Thank you.' invented over a talk's 10.9 s music tail", async () => {
    mockFetch({ text: "unused", duration: 471.26, segments: fixtures.long7min_mp3_tail.segments });
    const { text, durationSec } = await requestGroqTranscription({ url: "https://cdn/clip.mp4" });
    expect(text.endsWith("it gives me my whole week back.")).toBe(true);
    expect(text).not.toMatch(/Thank you\.$/);
    expect(durationSec).toBe(471.26);
  });

  it("returns the script without the ' you' invented over the 59 s clip's music tail", async () => {
    mockFetch(fixtures.speechMusicTail_ogg);
    const { text } = await requestGroqTranscription({ url: "https://cdn/clip.mp4" });
    expect(text.endsWith("and it costs nothing.")).toBe(true);
  });

  it("returns Groq's text verbatim when nothing is dropped", async () => {
    mockFetch({ ...fixtures.long15min_ogg_tail, duration: 927 });
    const { text } = await requestGroqTranscription({ url: "https://cdn/clip.mp4" });
    expect(text).toBe(fixtures.long15min_ogg_tail.text);
  });

  it("a clip that is ALL invented text (125 s tone) is an EmptyTranscriptError carrying the real duration", async () => {
    mockFetch(fixtures.tone125s_ogg);
    await expect(
      transcribeBufferWithGroqDetailed(new ArrayBuffer(8)),
    ).rejects.toMatchObject({ name: "EmptyTranscriptError", durationSec: 125.02 });
  });
});
