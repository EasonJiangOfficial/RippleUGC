import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { transcribeFromUrl, hasDeepgramKey } from "@/lib/inspiration/deepgram";

const ORIGINAL_KEY = process.env.DEEPGRAM_API_KEY;

beforeEach(() => {
  vi.restoreAllMocks();
  process.env.DEEPGRAM_API_KEY = "dg-test-key";
});

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.DEEPGRAM_API_KEY;
  else process.env.DEEPGRAM_API_KEY = ORIGINAL_KEY;
});

function mockFetch(impl: (url: string, init: RequestInit) => Response) {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
    Promise.resolve(impl(String(input), (init ?? {}) as RequestInit)),
  );
}

describe("hasDeepgramKey", () => {
  it("is true when DEEPGRAM_API_KEY is set", () => {
    expect(hasDeepgramKey()).toBe(true);
  });

  it("is false when DEEPGRAM_API_KEY is absent", () => {
    delete process.env.DEEPGRAM_API_KEY;
    expect(hasDeepgramKey()).toBe(false);
  });
});

describe("transcribeFromUrl", () => {
  it("returns null and makes no request when no key is configured", async () => {
    delete process.env.DEEPGRAM_API_KEY;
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
    const spy = mockFetch(() => new Response("{}"));
    expect(await transcribeFromUrl("file:///etc/passwd")).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("POSTs the URL as JSON with Token auth and nova-3 + smart_format", async () => {
    let seenUrl = "";
    let seenInit: RequestInit = {};
    mockFetch((url, init) => {
      seenUrl = url;
      seenInit = init;
      return new Response(
        JSON.stringify({
          results: {
            channels: [
              { alternatives: [{ transcript: "hello from deepgram" }] },
            ],
          },
        }),
        { status: 200 },
      );
    });

    const text = await transcribeFromUrl("https://cdn.example.com/clip.mp4");
    expect(text).toBe("hello from deepgram");

    expect(seenUrl).toContain("https://api.deepgram.com/v1/listen");
    expect(seenUrl).toContain("model=nova-3");
    expect(seenUrl).toContain("smart_format=true");
    expect(seenInit.method).toBe("POST");
    const headers = seenInit.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Token dg-test-key");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(seenInit.body))).toEqual({
      url: "https://cdn.example.com/clip.mp4",
    });
  });

  it("returns null on a non-2xx response (best-effort, no throw)", async () => {
    mockFetch(() => new Response("server error", { status: 500 }));
    expect(await transcribeFromUrl("https://cdn/clip.mp4")).toBeNull();
  });

  it("returns null when the response has no transcript", async () => {
    mockFetch(
      () =>
        new Response(
          JSON.stringify({ results: { channels: [{ alternatives: [{}] }] } }),
          { status: 200 },
        ),
    );
    expect(await transcribeFromUrl("https://cdn/clip.mp4")).toBeNull();
  });

  it("returns null when fetch throws (network error)", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    expect(await transcribeFromUrl("https://cdn/clip.mp4")).toBeNull();
  });
});
