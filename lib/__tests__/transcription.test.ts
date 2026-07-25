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
import { ReferenceVideoType } from "@prisma/client";

// ─── Prisma mock — hoisted so the import resolves to it ────────────────────
const prismaMock = vi.hoisted(() => ({
  publicCreatorVideo: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  trendVideo: {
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

// ─── fs/promises mock — downloadViaYtDlp downloads to a temp dir, then reads
// the produced file. `ytDlpFile` controls what the post-download readdir/
// readFile see: a "media.mp4" with bytes (download succeeded) or nothing
// (download failed). ──────────────────────────────────────────────────────
let ytDlpFile: { name: string; bytes: Buffer } | null = null;
const fsMock = vi.hoisted(() => ({
  mkdtemp: vi.fn(),
  readdir: vi.fn(),
  readFile: vi.fn(),
  rm: vi.fn(),
}));
vi.mock("fs/promises", () => fsMock);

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

/**
 * A media response that exposes a streaming body via `body.getReader()`,
 * yielding the given chunks one read() at a time. `contentLength` controls the
 * declared `content-length` header (omit → header absent, exercising the
 * mid-stream backstop). Mirrors how undici surfaces a real fetch response so
 * downloadMediaBytes takes its streaming branch instead of arrayBuffer().
 */
function streamingMediaResponse(
  chunks: Uint8Array[],
  contentLength?: number,
): Response {
  let i = 0;
  return {
    ok: true,
    status: 200,
    headers: {
      get: (k: string) => {
        if (k === "content-type") return "video/mp4";
        if (k === "content-length")
          return contentLength != null ? String(contentLength) : null;
        return null;
      },
    },
    body: {
      getReader: () => ({
        read: async () =>
          i < chunks.length
            ? { done: false, value: chunks[i++] }
            : { done: true, value: undefined },
        cancel: async () => {},
      }),
    },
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
  prismaMock.trendVideo.update.mockResolvedValue({});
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

  // fs/promises defaults for downloadViaYtDlp. ytDlpFile=null → no file
  // produced (download failed). Tests set it to simulate a successful download.
  ytDlpFile = null;
  fsMock.mkdtemp.mockResolvedValue("/tmp/rt-transcribe-test");
  fsMock.rm.mockResolvedValue(undefined);
  fsMock.readdir.mockImplementation(async () =>
    ytDlpFile ? [ytDlpFile.name] : [],
  );
  fsMock.readFile.mockImplementation(async () =>
    ytDlpFile ? ytDlpFile.bytes : Buffer.alloc(0),
  );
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

  it("falls back to a yt-dlp file download when the mediaUrl yields no bytes, and stores the transcript", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/expired.mp4",
      postUrl: "https://tiktok.com/@a/video/1",
      transcript: null,
    });
    // yt-dlp -o "downloads" a file: execFile succeeds AND the temp dir has it.
    ytDlpBehavior = (cb) => cb(null, "", "");
    ytDlpFile = { name: "media.mp4", bytes: Buffer.from([1, 2, 3, 4]) };

    const fetchSpy = vi.fn(async (url: string) => {
      if (url === GROQ_URL) return groqResponse("downloaded transcript");
      if (url === "https://cdn/expired.mp4") return htmlResponse(); // stored mediaUrl dead → no bytes
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    const result = await transcribeFromMedia("v1");

    expect(result).toBe("downloaded transcript");
    expect(execFileMock).toHaveBeenCalled(); // yt-dlp -o invoked
    // Persist is transcript-only now (no resolved-URL caching).
    expect(prismaMock.publicCreatorVideo.update).toHaveBeenCalledWith({
      where: { id: "v1" },
      data: { transcript: "downloaded transcript" },
    });
  });

  it("throws when the video row is missing", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue(null);
    vi.stubGlobal("fetch", vi.fn());
    await expect(transcribeFromMedia("missing")).rejects.toThrow(/not found/i);
  });

  it("throws when no media can be downloaded (no inline bytes, yt-dlp download fails)", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://tiktok.com/@a/video/1",
      transcript: null,
    });
    // execFile (yt-dlp -o) fails for every candidate → no file produced.
    ytDlpBehavior = (cb) => cb(new Error("yt-dlp failed"), "", "");
    ytDlpFile = null;
    vi.stubGlobal("fetch", vi.fn());
    await expect(transcribeFromMedia("v1")).rejects.toThrow(/could not download/i);
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
  });

  it("throws (does NOT swallow) when persisting the transcript fails", async () => {
    // A produced-but-unpersisted transcript is invisible to the polling client,
    // so the worker job must fail (BullMQ retry + alert) rather than swallow it.
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/clip.mp4",
      postUrl: "https://tiktok.com/@a/video/1",
      transcript: null,
    });
    prismaMock.publicCreatorVideo.update.mockRejectedValueOnce(
      new Error("db write failed"),
    );
    const fetchSpy = vi.fn(async (url: string) =>
      url === GROQ_URL ? groqResponse("hello world") : mediaResponse(),
    );
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    await expect(transcribeFromMedia("v1")).rejects.toThrow(/db write failed/i);
  });

  it("with no referenceType arg still reads/writes publicCreatorVideo (back-compat default)", async () => {
    // Load-bearing default: existing single-arg callers (this test included)
    // AND in-flight BullMQ jobs enqueued before this deploy carry job data
    // with no `referenceType` field — both must keep hitting
    // publicCreatorVideo, never trendVideo.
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
    expect(prismaMock.publicCreatorVideo.findUnique).toHaveBeenCalledWith({
      where: { id: "v1" },
      select: { mediaUrl: true, postUrl: true, transcript: true },
    });
    expect(prismaMock.publicCreatorVideo.update).toHaveBeenCalledWith({
      where: { id: "v1" },
      data: { transcript: "hello world" },
    });
    expect(prismaMock.trendVideo.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.trendVideo.update).not.toHaveBeenCalled();
  });

  it("with referenceType=TREND_VIDEO reads/writes trendVideo, never publicCreatorVideo", async () => {
    prismaMock.trendVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/trend-clip.mp4",
      postUrl: "https://tiktok.com/@b/video/2",
      transcript: null,
    });
    const fetchSpy = vi.fn(async (url: string) =>
      url === GROQ_URL ? groqResponse("trend transcript") : mediaResponse(),
    );
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    const result = await transcribeFromMedia(
      "t1",
      ReferenceVideoType.TREND_VIDEO,
    );

    expect(result).toBe("trend transcript");
    expect(prismaMock.trendVideo.findUnique).toHaveBeenCalledWith({
      where: { id: "t1" },
      select: { mediaUrl: true, postUrl: true, transcript: true },
    });
    expect(prismaMock.trendVideo.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: { transcript: "trend transcript" },
    });
    expect(prismaMock.publicCreatorVideo.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
  });

  it("short-circuits on a cached TrendVideo transcript (no download, no Groq call)", async () => {
    prismaMock.trendVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/trend-clip.mp4",
      postUrl: "https://tiktok.com/@b/video/2",
      transcript: "already have this one",
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const result = await transcribeFromMedia(
      "t1",
      ReferenceVideoType.TREND_VIDEO,
    );

    expect(result).toBe("already have this one");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(execFileMock).not.toHaveBeenCalled();
    expect(prismaMock.trendVideo.update).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.findUnique).not.toHaveBeenCalled();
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

  it("streams real bytes when under the cap (content-length present)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        streamingMediaResponse(
          [new Uint8Array([1, 2]), new Uint8Array([3, 4])],
          4,
        ),
      ) as unknown as typeof fetch,
    );
    const bytes = await downloadMediaBytes("https://cdn/clip.mp4", 8);
    expect(bytes).not.toBeNull();
    expect(bytes!.byteLength).toBe(4);
    expect(new Uint8Array(bytes!)).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it("rejects (null) when content-length already exceeds the cap — no download", async () => {
    // A reader that would throw if read — proves we bail on the header alone.
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: {
        get: (k: string) => {
          if (k === "content-type") return "video/mp4";
          if (k === "content-length") return "999";
          return null;
        },
      },
      body: {
        getReader: () => ({
          read: async () => {
            throw new Error("should not read past the content-length pre-check");
          },
          cancel: async () => {},
        }),
      },
    }));
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);
    expect(await downloadMediaBytes("https://cdn/huge.mp4", 8)).toBeNull();
  });

  it("aborts mid-stream when the running total passes the cap (no content-length)", async () => {
    // 3 × 4-byte chunks = 12 bytes streamed with NO declared length; the cap
    // is 8, so it must abort once the running total crosses it.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        streamingMediaResponse([
          new Uint8Array([1, 2, 3, 4]),
          new Uint8Array([5, 6, 7, 8]),
          new Uint8Array([9, 10, 11, 12]),
        ]),
      ) as unknown as typeof fetch,
    );
    expect(await downloadMediaBytes("https://cdn/chunked.mp4", 8)).toBeNull();
  });

  it("enforces the cap via arrayBuffer() when no readable stream is exposed", async () => {
    // mediaResponse() has no `body`, so the post-download backstop runs.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => mediaResponse(new Uint8Array([1, 2, 3, 4]).buffer)) as unknown as typeof fetch,
    );
    expect(await downloadMediaBytes("https://cdn/clip.mp4", 2)).toBeNull();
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
