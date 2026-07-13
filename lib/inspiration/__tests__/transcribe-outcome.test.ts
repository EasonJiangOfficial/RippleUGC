/**
 * Tests for transcribeFromUrlWithOutcome — the structured-result transcription
 * used by the re-scrape-on-403 recovery path. Verifies each Groq response maps
 * to the right discriminated status, and (mutation-smoke target) that a
 * media-fetch 403 maps to `media-unfetchable` while a rate-limit maps to
 * `error` — the split the whole recovery feature hinges on.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  transcribeFromUrlWithOutcome,
  transcribeFromUrl,
} from "@/lib/inspiration/transcribe";

const ORIGINAL_KEY = process.env.GROQ_API_KEY;
const TEST_KEY = "gsk_unit_test_key_value";

beforeEach(() => {
  vi.restoreAllMocks();
  process.env.GROQ_API_KEY = TEST_KEY;
});

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = ORIGINAL_KEY;
});

function mockFetch(impl: (url: string, init: RequestInit) => Response) {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
    Promise.resolve(impl(String(input), (init ?? {}) as RequestInit)),
  );
}

describe("transcribeFromUrlWithOutcome", () => {
  it("ok on a 200 with transcript text (trimmed); durationSec null when absent", async () => {
    mockFetch(() => new Response(JSON.stringify({ text: "  hello world  " }), { status: 200 }));
    const out = await transcribeFromUrlWithOutcome("https://cdn/clip.mp4");
    expect(out).toEqual({ status: "ok", transcript: "hello world", durationSec: null });
  });

  it("ok surfaces Groq's top-level `duration` (verbose_json) as durationSec", async () => {
    mockFetch(() =>
      new Response(JSON.stringify({ text: "hi", duration: 42.5 }), { status: 200 }),
    );
    const out = await transcribeFromUrlWithOutcome("https://cdn/clip.mp4");
    expect(out).toEqual({ status: "ok", transcript: "hi", durationSec: 42.5 });
  });

  it("ok coerces a non-numeric / negative `duration` to null (never books a bogus figure)", async () => {
    mockFetch(() =>
      new Response(JSON.stringify({ text: "hi", duration: "nope" }), { status: 200 }),
    );
    const bad = await transcribeFromUrlWithOutcome("https://cdn/clip.mp4");
    expect(bad).toEqual({ status: "ok", transcript: "hi", durationSec: null });

    mockFetch(() =>
      new Response(JSON.stringify({ text: "hi", duration: -3 }), { status: 200 }),
    );
    const neg = await transcribeFromUrlWithOutcome("https://cdn/clip.mp4");
    expect(neg).toEqual({ status: "ok", transcript: "hi", durationSec: null });
  });

  it("empty on a 200 whose transcript is whitespace only — CARRIES Groq's duration (F3)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Whitespace text still PROCESSED audio; Groq reports its length.
    mockFetch(() =>
      new Response(JSON.stringify({ text: "   ", duration: 90 }), { status: 200 }),
    );
    const out = await transcribeFromUrlWithOutcome("https://cdn/clip.mp4");
    // The whole point of F3: the empty outcome carries the real audio length so
    // a metered caller reconciles the reservation instead of refunding it.
    expect(out).toEqual({ status: "empty", durationSec: 90 });
    warn.mockRestore();
  });

  it("empty when the provider returns no text — CARRIES the duration off the throw sentinel (F3)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Empty text makes requestGroqTranscription throw EmptyTranscriptError, which
    // now carries Groq's reported duration; transcribe.ts unpacks it.
    mockFetch(() =>
      new Response(JSON.stringify({ text: "", duration: 90 }), { status: 200 }),
    );
    const out = await transcribeFromUrlWithOutcome("https://cdn/clip.mp4");
    expect(out).toEqual({ status: "empty", durationSec: 90 });
    warn.mockRestore();
  });

  it("empty with no reported duration → durationSec null (honest unknown length)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch(() => new Response(JSON.stringify({ text: "" }), { status: 200 }));
    const out = await transcribeFromUrlWithOutcome("https://cdn/clip.mp4");
    expect(out).toEqual({ status: "empty", durationSec: null });
    warn.mockRestore();
  });

  it("media-unfetchable on a 403 'failed to retrieve media'", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch(() => new Response("failed to retrieve media", { status: 403 }));
    const out = await transcribeFromUrlWithOutcome("https://cdn/expired.mp4");
    expect(out.status).toBe("media-unfetchable");
    if (out.status === "media-unfetchable") {
      expect(out.message).toContain("403");
    }
    warn.mockRestore();
  });

  it("error (NOT media-unfetchable) on a 429 rate-limit", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch(() => new Response("rate limit exceeded", { status: 429 }));
    const out = await transcribeFromUrlWithOutcome("https://cdn/clip.mp4");
    expect(out.status).toBe("error");
    warn.mockRestore();
  });

  it("error (NOT media-unfetchable) on a 500", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch(() => new Response("internal server error", { status: 500 }));
    const out = await transcribeFromUrlWithOutcome("https://cdn/clip.mp4");
    expect(out.status).toBe("error");
    warn.mockRestore();
  });

  it("error on a network throw (transient)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNRESET"));
    const out = await transcribeFromUrlWithOutcome("https://cdn/clip.mp4");
    expect(out.status).toBe("error");
    warn.mockRestore();
  });

  it("skipped (no request) when no key / no url / non-http url", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const spy = mockFetch(() => new Response("{}"));

    delete process.env.GROQ_API_KEY;
    expect((await transcribeFromUrlWithOutcome("https://cdn/x.mp4")).status).toBe("skipped");

    process.env.GROQ_API_KEY = TEST_KEY;
    expect((await transcribeFromUrlWithOutcome(null)).status).toBe("skipped");
    expect((await transcribeFromUrlWithOutcome("file:///etc/passwd")).status).toBe("skipped");

    expect(spy).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("transcribeFromUrl still collapses every non-ok outcome to null", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch(() => new Response("failed to retrieve media", { status: 403 }));
    expect(await transcribeFromUrl("https://cdn/expired.mp4")).toBeNull();
    warn.mockRestore();
  });
});
