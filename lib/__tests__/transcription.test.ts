/**
 * Tests for lib/transcription.ts — the shared worker transcription path.
 *
 * The four load-bearing branches each get a dedicated test:
 *   - cached transcript short-circuits (no download / no Groq call)
 *   - a working mediaUrl downloads inline → Groq → stored
 *   - a null/HTML mediaUrl falls back to resolveVideoUrl (yt-dlp) → download
 *   - the resolved transcript (and freshly-resolved mediaUrl) is persisted
 *
 * Prisma, global fetch, and the yt-dlp child_process exec are all mocked, so
 * the suite is DB-free, network-free, and binary-free (runs in milliseconds).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Prisma mock — hoisted so the import resolves to it ────────────────────
const prismaMock = vi.hoisted(() => ({
  publicCreatorVideo: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

// ─── child_process.execFile mock — stands in for the yt-dlp binary ─────────
// resolveVideoUrl shells out via execFile(binary, args, opts, cb). The mock
// callback shape mirrors Node's: (err, stdout, stderr). `ytDlpBehavior` is
// swapped per-test to simulate "resolved a URL" vs "binary missing".
const execFileMock = vi.hoisted(() =>
  vi.fn(
    (
      _binary: string,
      _args: readonly string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      ytDlpBehavior(cb);
    },
  ),
);
let ytDlpBehavior: (
  cb: (err: Error | null, stdout: string, stderr: string) => void,
) => void;
vi.mock("child_process", () => ({ execFile: execFileMock }));

import {
  transcribeFromMedia,
  downloadMediaBytes,
  resolveVideoUrl,
} from "@/lib/transcription";

// ─── Fetch fakes ───────────────────────────────────────────────────────────

/** A media (non-HTML, ok) response carrying the given bytes. */
function mediaResponse(bytes = new Uint8Array([1, 2, 3, 4]).buffer): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "video/mp4" : null) },
    arrayBuffer: async () => bytes,
  } as unknown as Response;
}

/** An HTML (bot-challenge / expired-link landing) response. */
function htmlResponse(): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "text/html" : null) },
    arrayBuffer: async () => new ArrayBuffer(0),
  } as unknown as Response;
}

/** A successful Groq Whisper transcription response. */
function groqResponse(text: string): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({ text }),
    text: async () => JSON.stringify({ text }),
    headers: { get: () => "application/json" },
  } as unknown as Response;
}

const GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GROQ_API_KEY = "test-key";
  prismaMock.publicCreatorVideo.update.mockResolvedValue({});
  // Restore the default execFile impl — clearAllMocks() resets call history
  // and return values but NOT a custom mockImplementation a prior test set,
  // so we re-point it at the `ytDlpBehavior`-driven default every test.
  execFileMock.mockImplementation(
    (
      _binary: string,
      _args: readonly string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      ytDlpBehavior(cb);
    },
  );
  // Default: yt-dlp resolves nothing (binary missing). Tests that need a
  // resolved URL override this.
  ytDlpBehavior = (cb) => cb(new Error("not found"), "", "");
});

describe("transcribeFromMedia", () => {
  it("short-circuits on a cached transcript (no download, no Groq call)", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/clip.mp4",
      postUrl: "https://tiktok.com/@a/video/1",
      transcript: "already done",
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const result = await transcribeFromMedia("v1");

    expect(result).toBe("already done");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(execFileMock).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
  });

  it("transcribes inline from a working mediaUrl and stores the transcript", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/clip.mp4",
      postUrl: "https://tiktok.com/@a/video/1",
      transcript: null,
    });
    const fetchSpy = vi.fn(async (url: string) =>
      url === GROQ_URL ? groqResponse("hello world") : mediaResponse(),
    );
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    const result = await transcribeFromMedia("v1");

    expect(result).toBe("hello world");
    // mediaUrl worked, so yt-dlp was never invoked.
    expect(execFileMock).not.toHaveBeenCalled();
    // Stored transcript; no fresh mediaUrl to cache (stored one already worked).
    expect(prismaMock.publicCreatorVideo.update).toHaveBeenCalledWith({
      where: { id: "v1" },
      data: { transcript: "hello world" },
    });
  });

  it("falls back to resolveVideoUrl (yt-dlp) when mediaUrl returns HTML, and caches the resolved URL", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/expired.mp4",
      postUrl: "https://tiktok.com/@a/video/1",
      transcript: null,
    });
    // yt-dlp resolves a fresh direct URL.
    ytDlpBehavior = (cb) => cb(null, "https://cdn/fresh.mp4\n", "");

    const fetchSpy = vi.fn(async (url: string) => {
      if (url === GROQ_URL) return groqResponse("resolved transcript");
      if (url === "https://cdn/expired.mp4") return htmlResponse(); // stored URL dead
      if (url === "https://cdn/fresh.mp4") return mediaResponse(); // resolved URL works
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    const result = await transcribeFromMedia("v1");

    expect(result).toBe("resolved transcript");
    expect(execFileMock).toHaveBeenCalled();
    // Stored transcript AND cached the freshly-resolved mediaUrl.
    expect(prismaMock.publicCreatorVideo.update).toHaveBeenCalledWith({
      where: { id: "v1" },
      data: { transcript: "resolved transcript", mediaUrl: "https://cdn/fresh.mp4" },
    });
  });

  it("throws when the video row is missing", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue(null);
    vi.stubGlobal("fetch", vi.fn());
    await expect(transcribeFromMedia("missing")).rejects.toThrow(/not found/i);
  });

  it("throws when no media can be downloaded (no inline bytes, yt-dlp resolves nothing)", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://tiktok.com/@a/video/1",
      transcript: null,
    });
    // ytDlpBehavior default: resolves nothing.
    vi.stubGlobal("fetch", vi.fn());
    await expect(transcribeFromMedia("v1")).rejects.toThrow(/could not download/i);
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
  });
});

describe("downloadMediaBytes", () => {
  it("returns bytes for a real media response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => mediaResponse()) as unknown as typeof fetch);
    const bytes = await downloadMediaBytes("https://cdn/clip.mp4");
    expect(bytes).not.toBeNull();
    expect(bytes!.byteLength).toBe(4);
  });

  it("returns null for an HTML response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse()) as unknown as typeof fetch);
    expect(await downloadMediaBytes("https://cdn/landing")).toBeNull();
  });

  it("returns null when fetch throws", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }) as unknown as typeof fetch,
    );
    expect(await downloadMediaBytes("https://cdn/clip.mp4")).toBeNull();
  });
});

describe("resolveVideoUrl", () => {
  it("returns the first URL yt-dlp prints", async () => {
    ytDlpBehavior = (cb) => cb(null, "https://cdn/a.mp4\nhttps://cdn/b.mp4\n", "");
    expect(await resolveVideoUrl("https://tiktok.com/@a/video/1")).toBe(
      "https://cdn/a.mp4",
    );
  });

  it("tries the /tmp/yt-dlp fallback when the bare binary errors", async () => {
    // First candidate ("yt-dlp") errors; second ("/tmp/yt-dlp") succeeds.
    const calls: string[] = [];
    ytDlpBehavior = () => {}; // unused — override execFile directly for sequencing
    execFileMock.mockImplementation(
      (binary: string, _args, _opts, cb: (e: Error | null, out: string, err: string) => void) => {
        calls.push(binary);
        if (binary === "yt-dlp") return cb(new Error("ENOENT"), "", "");
        return cb(null, "https://cdn/fallback.mp4\n", "");
      },
    );
    const url = await resolveVideoUrl("https://tiktok.com/@a/video/1");
    expect(url).toBe("https://cdn/fallback.mp4");
    expect(calls).toEqual(["yt-dlp", "/tmp/yt-dlp"]);
  });

  it("returns null when every candidate errors", async () => {
    ytDlpBehavior = (cb) => cb(new Error("ENOENT"), "", "");
    expect(await resolveVideoUrl("https://tiktok.com/@a/video/1")).toBeNull();
  });
});
