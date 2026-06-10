/**
 * Tests for lib/inspiration/transcribe.ts — the Groq-backed transcribe-by-URL
 * helper. Pins the exact request shape (endpoint, auth header, multipart
 * `url` + `model` fields) so a provider/API drift fails loudly, and the
 * never-throws-on-recoverable-failure contract callers rely on.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { transcribeFromUrl, hasAsrKey } from "@/lib/inspiration/transcribe";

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

describe("hasAsrKey", () => {
  it("is true when GROQ_API_KEY is set", () => {
    expect(hasAsrKey()).toBe(true);
  });

  it("is false when GROQ_API_KEY is absent", () => {
    delete process.env.GROQ_API_KEY;
    expect(hasAsrKey()).toBe(false);
  });
});

describe("transcribeFromUrl", () => {
  it("returns null and makes no request when no key is configured", async () => {
    delete process.env.GROQ_API_KEY;
    const spy = mockFetch(() => new Response("{}"));
    expect(await transcribeFromUrl("https://cdn/clip.mp4")).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("returns null for a missing media URL", async () => {
    const spy = mockFetch(() => new Response("{}"));
    expect(await transcribeFromUrl(null)).toBeNull();
    expect(await transcribeFromUrl("")).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("returns null for a non-http(s) media URL", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const spy = mockFetch(() => new Response("{}"));
    expect(await transcribeFromUrl("file:///etc/passwd")).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("POSTs multipart form-data with url + whisper-large-v3-turbo and Bearer auth", async () => {
    let seenUrl = "";
    let seenInit: RequestInit = {};
    mockFetch((url, init) => {
      seenUrl = url;
      seenInit = init;
      return new Response(JSON.stringify({ text: " hello from groq " }), {
        status: 200,
      });
    });

    const text = await transcribeFromUrl("https://cdn.example.com/clip.mp4");
    expect(text).toBe("hello from groq");

    // Endpoint + method — Groq's OpenAI-compatible transcriptions API.
    expect(seenUrl).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    expect(seenInit.method).toBe("POST");

    // Bearer auth with the GROQ key (NOT Deepgram's legacy `Token` scheme).
    const headers = seenInit.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${TEST_KEY}`);

    // Body is multipart form-data carrying the `url` parameter (Groq fetches
    // the media itself) and the model id.
    const body = seenInit.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get("url")).toBe("https://cdn.example.com/clip.mp4");
    expect(body.get("model")).toBe("whisper-large-v3-turbo");
    expect(body.get("response_format")).toBe("verbose_json");
    // URL mode — no file part.
    expect(body.get("file")).toBeNull();
  });

  it("returns null on a non-2xx response (best-effort, no throw) without logging the key", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch(() => new Response("server error", { status: 500 }));
    expect(await transcribeFromUrl("https://cdn/clip.mp4")).toBeNull();
    // The failure is logged, but the API key never is.
    const logged = warnSpy.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).not.toContain(TEST_KEY);
    warnSpy.mockRestore();
  });

  it("returns null when the response has no transcript text", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch(() => new Response(JSON.stringify({ text: "" }), { status: 200 }));
    expect(await transcribeFromUrl("https://cdn/clip.mp4")).toBeNull();
    warnSpy.mockRestore();
  });

  it("returns null when fetch throws (network error)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    expect(await transcribeFromUrl("https://cdn/clip.mp4")).toBeNull();
    warnSpy.mockRestore();
  });
});
