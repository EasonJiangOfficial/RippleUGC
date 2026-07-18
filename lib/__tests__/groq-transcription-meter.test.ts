/**
 * lib/groq-transcription.ts — cost-dashboard metering (lib/usage/meter.ts) on
 * the shared requestGroqTranscription caller. Fetch + meterUsage are both
 * mocked so we can assert exact attribution/quantity/timing without a DB.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const meterUsageMock = vi.hoisted(() => vi.fn().mockResolvedValue({ ok: true }));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: meterUsageMock }));

import {
  requestGroqTranscription,
  EmptyTranscriptError,
  GROQ_WHISPER_MODEL,
} from "@/lib/groq-transcription";

const ORIGINAL_KEY = process.env.GROQ_API_KEY;

beforeEach(() => {
  vi.restoreAllMocks();
  meterUsageMock.mockClear();
  meterUsageMock.mockResolvedValue({ ok: true });
  process.env.GROQ_API_KEY = "gsk_test";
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

describe("requestGroqTranscription — cost-dashboard metering", () => {
  it("meters real audio_second quantity (rounded up) on a successful transcript, system-attributed by default", async () => {
    mockFetch({ text: "hello world", duration: 12.4 });

    await requestGroqTranscription({ url: "https://example.com/a.mp4" });

    expect(meterUsageMock).toHaveBeenCalledTimes(1);
    expect(meterUsageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        attributionKey: "system:groq-transcription",
        userId: null,
        provider: "groq",
        operation: "asr",
        model: GROQ_WHISPER_MODEL,
        unit: "audio_second",
        quantity: 13, // ceil(12.4)
        estimatedQty: false,
      }),
    );
  });

  it("attributes to a real user when userId is passed (not the default system key)", async () => {
    mockFetch({ text: "hi", duration: 5 });

    await requestGroqTranscription(
      { url: "https://example.com/a.mp4" },
      { userId: "user-99" },
    );

    expect(meterUsageMock).toHaveBeenCalledWith(
      expect.objectContaining({ attributionKey: "user:user-99", userId: "user-99" }),
    );
  });

  it("uses a custom system attributionReason when the caller provides one", async () => {
    mockFetch({ text: "hi", duration: 5 });

    await requestGroqTranscription(
      { url: "https://example.com/a.mp4" },
      { attributionReason: "public-creator-transcription" },
    );

    expect(meterUsageMock).toHaveBeenCalledWith(
      expect.objectContaining({ attributionKey: "system:public-creator-transcription" }),
    );
  });

  it("F3: STILL meters real duration on an EmptyTranscriptError (Groq processed real audio) — thrown AFTER metering", async () => {
    mockFetch({ text: "", duration: 90 });

    await expect(
      requestGroqTranscription({ url: "https://example.com/a.mp4" }),
    ).rejects.toBeInstanceOf(EmptyTranscriptError);

    expect(meterUsageMock).toHaveBeenCalledTimes(1);
    expect(meterUsageMock).toHaveBeenCalledWith(
      expect.objectContaining({ quantity: 90 }),
    );
  });

  it("never meters when Groq omits a usable duration (never fabricates a quantity)", async () => {
    mockFetch({ text: "hello" }); // no `duration` field at all

    await requestGroqTranscription({ url: "https://example.com/a.mp4" });

    expect(meterUsageMock).not.toHaveBeenCalled();
  });

  it("never meters on a non-ok HTTP response — provider call failed, nothing was processed", async () => {
    mockFetch({ error: "rate limited" }, 429);

    await expect(
      requestGroqTranscription({ url: "https://example.com/a.mp4" }),
    ).rejects.toThrow();

    expect(meterUsageMock).not.toHaveBeenCalled();
  });

  it("never meters when GROQ_API_KEY is missing (no provider call attempted)", async () => {
    delete process.env.GROQ_API_KEY;
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await expect(
      requestGroqTranscription({ url: "https://example.com/a.mp4" }),
    ).rejects.toThrow("GROQ_API_KEY is not configured");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(meterUsageMock).not.toHaveBeenCalled();
  });
});
