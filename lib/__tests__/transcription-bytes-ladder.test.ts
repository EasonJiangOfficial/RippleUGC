/**
 * lib/transcription.ts — `resolveTranscriptionBytes`, the media ladder now
 * shared by the worker and the Vercel inline path.
 *
 * The rungs it has to get right:
 *   - a fresh stored mediaUrl short-circuits everything (rung "mediaUrl");
 *   - `allowYtDlp: false` NEVER spawns the binary — on Vercel that is a
 *     guaranteed ENOENT and pure added latency;
 *   - an Instagram post whose stored URL is dead resolves a FRESH one over
 *     RapidAPI (rung "ig-rapidapi"). That case — measured 0 bytes in 0.7 s,
 *     every time — is exactly why every Instagram paste used to fall to the
 *     worker queue;
 *   - with every rung exhausted it reports no bytes rather than throwing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { fetchInstagramPostViaRapidApiDetailedMock } = vi.hoisted(() => ({
  fetchInstagramPostViaRapidApiDetailedMock: vi.fn(),
}));
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramPostViaRapidApiDetailed: fetchInstagramPostViaRapidApiDetailedMock,
}));

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock("child_process", () => ({ execFile: execFileMock }));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { resolveTranscriptionBytes } from "@/lib/transcription";

const IG_POST = "https://www.instagram.com/reel/DboX35HAlgT/";

function mediaResponse(byteLength: number): Response {
  return new Response(new Uint8Array(byteLength), {
    status: 200,
    headers: { "content-type": "video/mp4" },
  });
}

describe("resolveTranscriptionBytes", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RAPIDAPI_KEY = "rapid-test";
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("uses a working stored mediaUrl and stops there", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValue(mediaResponse(16)) as unknown as typeof fetch;

    const out = await resolveTranscriptionBytes(
      { mediaUrl: "https://cdn.example/clip.mp4", postUrl: IG_POST },
      { allowYtDlp: true },
    );
    expect(out.rung).toBe("mediaUrl");
    expect(out.bytes?.byteLength).toBe(16);
    expect(execFileMock).not.toHaveBeenCalled();
    expect(fetchInstagramPostViaRapidApiDetailedMock).not.toHaveBeenCalled();
  });

  it("resolves a FRESH Instagram URL when the stored one is dead", async () => {
    const fetchMock = vi
      .fn()
      // Rung 1: the stored CDN link has expired — an empty 200, i.e. no bytes.
      .mockResolvedValueOnce(mediaResponse(0))
      // Rung 4: the freshly-resolved URL serves the real file.
      .mockResolvedValueOnce(mediaResponse(2048));
    global.fetch = fetchMock as unknown as typeof fetch;
    fetchInstagramPostViaRapidApiDetailedMock.mockResolvedValue({
      kind: "ok",
      result: { mediaUrl: "https://cdn.example/fresh.mp4" },
    });

    const out = await resolveTranscriptionBytes(
      { mediaUrl: "https://cdn.example/expired.mp4", postUrl: IG_POST },
      { allowYtDlp: false },
    );
    expect(out.rung).toBe("ig-rapidapi");
    expect(out.bytes?.byteLength).toBe(2048);
    // The point of allowYtDlp:false — no binary is even attempted.
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it("never spawns yt-dlp when allowYtDlp is false, even with no other rung left", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValue(mediaResponse(0)) as unknown as typeof fetch;
    fetchInstagramPostViaRapidApiDetailedMock.mockResolvedValue({
      kind: "indeterminate",
      detail: "no-api-key",
    });

    const out = await resolveTranscriptionBytes(
      { mediaUrl: null, postUrl: IG_POST },
      { allowYtDlp: false },
    );
    expect(out.bytes).toBeNull();
    expect(out.rung).toBe("none");
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it("reports no bytes rather than throwing when the fresh lookup fails", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValue(mediaResponse(0)) as unknown as typeof fetch;
    fetchInstagramPostViaRapidApiDetailedMock.mockRejectedValue(
      new Error("looter2 budget exhausted"),
    );

    await expect(
      resolveTranscriptionBytes(
        { mediaUrl: null, postUrl: IG_POST },
        { allowYtDlp: false },
      ),
    ).resolves.toEqual({ bytes: null, rung: "none", quotaRefusal: null });
  });

  it("does not try the Instagram rung for a non-Instagram url", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValue(mediaResponse(0)) as unknown as typeof fetch;

    const out = await resolveTranscriptionBytes(
      { mediaUrl: null, postUrl: "https://www.youtube.com/shorts/abc" },
      { allowYtDlp: false },
    );
    expect(out.bytes).toBeNull();
    expect(fetchInstagramPostViaRapidApiDetailedMock).not.toHaveBeenCalled();
  });
});
