/**
 * Tests for lib/transcription.ts — the shared worker transcription path.
 *
 * The four load-bearing branches each get a dedicated test:
 *   - cached transcript short-circuits (no download / no Groq call)
 *   - a working mediaUrl downloads inline → Groq → stored
 *   - a null/HTML mediaUrl falls back to resolveVideoUrl (yt-dlp) → download
 *   - the resolved transcript (and freshly-resolved mediaUrl) is persisted
 *
 * Plus the cross-table transcript cache + ASR daily budget gate this worker
 * path now goes through (see "cross-table cache" / "ASR budget gate" describe
 * blocks below) — this is the MAJORITY transcription path (the route returns
 * 202 and this function does the real work), so both guards matter here as
 * much as in the route.
 *
 * Prisma, global fetch, and the yt-dlp child_process exec are all mocked, so
 * the suite is DB-free, network-free, and binary-free (runs in milliseconds).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ReferenceVideoType } from "@prisma/client";

// ─── Cross-table cache + ASR budget mocks ──────────────────────────────────
// Defaults (set in beforeEach below) make every PRE-EXISTING test in this
// file behave exactly as before: no cache hit, budget always allowed.
const {
  findCachedTranscriptMock,
  saveCachedTranscriptMock,
  reserveTranscriptionBudgetMock,
  budgetReleaseMock,
  budgetReconcileMock,
} = vi.hoisted(() => ({
  findCachedTranscriptMock: vi.fn(),
  saveCachedTranscriptMock: vi.fn(),
  reserveTranscriptionBudgetMock: vi.fn(),
  budgetReleaseMock: vi.fn(),
  budgetReconcileMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/transcript-lookup", () => ({
  findCachedTranscript: findCachedTranscriptMock,
  saveCachedTranscript: saveCachedTranscriptMock,
}));
vi.mock("@/lib/transcribe-budget", async () => {
  const actual = await vi.importActual<typeof import("@/lib/transcribe-budget")>(
    "@/lib/transcribe-budget",
  );
  return {
    ...actual,
    reserveTranscriptionBudget: reserveTranscriptionBudgetMock,
  };
});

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
  // Real requestGroqTranscription (unmocked in this file) calls meterUsage
  // whenever a test's groqResponse() includes a `duration` — meterUsage is
  // fail-open (catches its own errors) so an unmocked usageMonthly wouldn't
  // crash a test, but mocking it keeps the run free of caught-error noise.
  usageMonthly: {
    upsert: vi.fn().mockResolvedValue({}),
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

// ─── RapidAPI tiktok-api23 resolve mock ────────────────────────────────────
// lib/transcription.ts's TikTok rung (downloadTikTokViaRapidApi) calls this
// BEFORE yt-dlp. Default (set in beforeEach) is "resolves nothing", so every
// PRE-EXISTING test in this file still exercises the exact yt-dlp fall-through
// it always did.
const resolveTikTokPlayableUrlMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  resolveTikTokPlayableUrl: resolveTikTokPlayableUrlMock,
}));
// Keep the REAL isMirrorableTikTokPageUrl + attempt count (the branch under
// test), but zero the inter-attempt delay so the exhausted-retry test does not
// spend 4 x 1.2s sleeping.
vi.mock("@/lib/inspiration/video-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/video-mirror")
  >("@/lib/inspiration/video-mirror");
  return { ...actual, TIKTOK_RESOLVE_RETRY_DELAY_MS: 0 };
});

// The scarce /api/download/* endpoint quota (500 per provider window) — a
// SEPARATE gate from the plan-wide daily budget. Default: room available, so
// every pre-existing test behaves exactly as it did.
const checkDownloadBudgetMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/tiktok-download-budget", () => ({
  checkTikTokDownloadBudget: checkDownloadBudgetMock,
}));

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
  // Added 2026-10-13: on the worker, downloadViaYtDlp stats the produced file
  // to decide memory (<= 24 MB) vs spill-to-file. Sized from `ytDlpFile`.
  stat: vi.fn(),
}));
vi.mock("fs/promises", () => fsMock);

import {
  transcribeFromMedia,
  downloadMediaBytes,
  resolveVideoUrl,
} from "@/lib/transcription";
import { AsrBudgetExhaustedError } from "@/lib/transcribe-budget";
import { TIKTOK_TRANSCRIPT_RESOLVE_ATTEMPTS } from "@/lib/inspiration/video-mirror";
import { TIKTOK_DOWNLOAD_QUOTA_MESSAGE } from "@/lib/transcription";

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

/**
 * A successful Groq Whisper transcription response. `duration` mirrors
 * Groq's `verbose_json` top-level field (audio length in seconds); omit it
 * to exercise the "Groq reported no usable duration" fallback path.
 */
function groqResponse(text: string, duration?: number): Response {
  const body = duration === undefined ? { text } : { text, duration };
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: () => "application/json" },
  } as unknown as Response;
}

const GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GROQ_API_KEY = "test-key";
  prismaMock.publicCreatorVideo.update.mockResolvedValue({});
  prismaMock.trendVideo.update.mockResolvedValue({});

  // Cross-table cache: no hit by default — every pre-existing test in this
  // file exercises the download→Groq path exactly as before.
  findCachedTranscriptMock.mockResolvedValue(null);
  saveCachedTranscriptMock.mockResolvedValue(undefined);
  // ASR budget: always allowed by default, with harmless release/reconcile.
  budgetReleaseMock.mockResolvedValue(undefined);
  budgetReconcileMock.mockResolvedValue(undefined);
  reserveTranscriptionBudgetMock.mockResolvedValue({
    release: budgetReleaseMock,
    reconcile: budgetReconcileMock,
  });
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

  // RapidAPI TikTok resolve: a key IS present (so the branch is genuinely
  // exercised rather than short-circuited on a missing env var) but resolves
  // nothing by default — pre-existing tests keep falling through to yt-dlp.
  process.env.RAPIDAPI_KEY = "test-rapidapi-key";
  resolveTikTokPlayableUrlMock.mockResolvedValue(null);
  checkDownloadBudgetMock
    .mockReset()
    .mockResolvedValue({ allowed: true, spent: 0, limit: 500, fromHeaders: true });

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
  fsMock.stat.mockImplementation(async () => ({
    size: ytDlpFile ? ytDlpFile.bytes.length : 0,
  }));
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

  // Regression guard for the transcription-latency fix (2026-08-31). ASR
  // discards the video frames, so downloading and re-uploading them was the
  // dominant cost of a transcription: measured against Groq
  // whisper-large-v3-turbo, the SAME 60 s of speech took a median 14.3 s as a
  // 17.43 MB reel-shaped mp4 and 2.4 s as a 1.68 MB audio-only file, for a
  // byte-identical 729-character transcript. If this selector ever drifts back
  // to a video format, every transcription silently gets ~10x its payload
  // back — slower, with nothing gained. Asserted on the REAL argv handed to
  // the binary, not on the exported constant, so a call site that stops using
  // the constant is caught too.
  it("asks yt-dlp for the audio track only, in an extension-agnostic output slot", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://instagram.com/reel/abc",
      transcript: null,
    });
    // A webm container — NOT mp4. Reading it back proves the output template
    // and the file lookup stay extension-agnostic now that the container is
    // whatever the platform happens to serve.
    ytDlpBehavior = (cb) => cb(null, "", "");
    ytDlpFile = { name: "media.webm", bytes: Buffer.from([1, 2, 3, 4]) };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === GROQ_URL) return groqResponse("audio-only transcript");
        throw new Error(`unexpected url ${url}`);
      }) as unknown as typeof fetch,
    );

    await expect(transcribeFromMedia("v1")).resolves.toBe(
      "audio-only transcript",
    );

    const args = execFileMock.mock.calls.at(-1)?.[1] as string[];
    expect(args[args.indexOf("-f") + 1]).toBe("bestaudio/best");
    // Neither `bestaudio` nor `best` is a multi-stream selection, so nothing
    // is ever merged — the flag only forced a pointless ffmpeg remux.
    expect(args).not.toContain("--merge-output-format");
    expect(args).toContain("--no-playlist");
    // %(ext)s, never a hardcoded .mp4 — the container is now platform-chosen.
    expect(args[args.indexOf("-o") + 1]).toMatch(/media\.%\(ext\)s$/);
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

describe("transcribeFromMedia — cross-table transcript cache", () => {
  it("a cache hit short-circuits: no download, no Groq call, persists onto THIS row", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/clip.mp4",
      postUrl: "https://www.instagram.com/reel/ABC123/",
      transcript: null,
    });
    findCachedTranscriptMock.mockResolvedValue({
      transcript: "cached elsewhere",
      via: "cache-table",
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const result = await transcribeFromMedia("v1");

    expect(result).toBe("cached elsewhere");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(execFileMock).not.toHaveBeenCalled();
    expect(reserveTranscriptionBudgetMock).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.update).toHaveBeenCalledWith({
      where: { id: "v1" },
      data: { transcript: "cached elsewhere" },
    });
    expect(saveCachedTranscriptMock).not.toHaveBeenCalled();
  });

  it("on a fresh transcription, write-throughs the cache with (postUrl, transcript, referenceType, videoId)", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/clip.mp4",
      postUrl: "https://www.instagram.com/reel/ABC123/",
      transcript: null,
    });
    const fetchSpy = vi.fn(async (url: string) =>
      url === GROQ_URL ? groqResponse("hello world") : mediaResponse(),
    );
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    const result = await transcribeFromMedia("v1");

    expect(result).toBe("hello world");
    expect(saveCachedTranscriptMock).toHaveBeenCalledWith(
      "https://www.instagram.com/reel/ABC123/",
      "hello world",
      ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      "v1",
    );
  });
});

describe("transcribeFromMedia — ASR daily budget gate", () => {
  it("reserves the budget AFTER a usable media buffer is found, BEFORE the Groq call", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/clip.mp4",
      postUrl: "https://www.instagram.com/reel/ABC123/",
      transcript: null,
    });
    const fetchSpy = vi.fn(async (url: string) =>
      url === GROQ_URL ? groqResponse("hello world") : mediaResponse(),
    );
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    await transcribeFromMedia("v1");
    expect(reserveTranscriptionBudgetMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to reconciling NOMINAL_ASR_SEC when Groq omits a usable duration", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/clip.mp4",
      postUrl: "https://www.instagram.com/reel/ABC123/",
      transcript: null,
    });
    const fetchSpy = vi.fn(async (url: string) =>
      // No `duration` field — Groq omitted it.
      url === GROQ_URL ? groqResponse("hello world") : mediaResponse(),
    );
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    await transcribeFromMedia("v1");
    expect(budgetReconcileMock).toHaveBeenCalledTimes(1);
    expect(budgetReconcileMock).toHaveBeenCalledWith(60); // NOMINAL_ASR_SEC
    expect(budgetReleaseMock).not.toHaveBeenCalled();
  });

  it("F5: reconciles to Groq's REAL reported duration, not the nominal placeholder", async () => {
    // A 3-minute (180s) clip — reconciling to NOMINAL_ASR_SEC (60) regardless
    // of real length is exactly the bug this fixes: a queue of long videos
    // would each book only 1 nominal minute, spending ~3x the intended daily
    // ceiling in real ASR time while the meter shows it as on-budget.
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/clip.mp4",
      postUrl: "https://www.instagram.com/reel/ABC123/",
      transcript: null,
    });
    const fetchSpy = vi.fn(async (url: string) =>
      url === GROQ_URL ? groqResponse("hello world", 180) : mediaResponse(),
    );
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    await transcribeFromMedia("v1");
    expect(budgetReconcileMock).toHaveBeenCalledWith(180);
    expect(budgetReconcileMock).not.toHaveBeenCalledWith(60);
    expect(budgetReleaseMock).not.toHaveBeenCalled();
  });

  it("AsrBudgetExhaustedError propagates UNCAUGHT — distinct from a download/transcription failure, and poisons nothing", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/clip.mp4",
      postUrl: "https://www.instagram.com/reel/ABC123/",
      transcript: null,
    });
    const retryAt = new Date("2026-07-25T00:00:00.000Z");
    reserveTranscriptionBudgetMock.mockRejectedValue(
      new AsrBudgetExhaustedError(retryAt),
    );
    const fetchSpy = vi.fn(async (url: string) =>
      url === GROQ_URL ? groqResponse("hello world") : mediaResponse(),
    );
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    await expect(transcribeFromMedia("v1")).rejects.toBeInstanceOf(
      AsrBudgetExhaustedError,
    );

    // Groq was NEVER called (the gate sits before it) — no ASR spend.
    expect(fetchSpy).not.toHaveBeenCalledWith(GROQ_URL, expect.anything());
    // Nothing was persisted or cached — exhaustion poisons no row state.
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
    expect(saveCachedTranscriptMock).not.toHaveBeenCalled();
  });

  it("a genuine Groq failure releases the reservation (not reconcile) and still throws the ORIGINAL error", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: "https://cdn/clip.mp4",
      postUrl: "https://www.instagram.com/reel/ABC123/",
      transcript: null,
    });
    const fetchSpy = vi.fn(async (url: string) =>
      url === GROQ_URL
        ? new Response(JSON.stringify({ error: "boom" }), { status: 500 })
        : mediaResponse(),
    );
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    await expect(transcribeFromMedia("v1")).rejects.toThrow();
    expect(budgetReleaseMock).toHaveBeenCalledTimes(1);
    expect(budgetReconcileMock).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
    expect(saveCachedTranscriptMock).not.toHaveBeenCalled();
  });
});

describe("transcribeFromMedia — TikTok goes through RapidAPI, not yt-dlp", () => {
  /**
   * The 2026-08-21 production fix. yt-dlp cannot reach TikTok from the
   * worker's datacenter IP (the residential proxy it used to ride was removed
   * on 2026-07-25), and TikTok rows deliberately carry no usable `mediaUrl`,
   * so before this rung existed EVERY TikTok transcription failed with
   * "Could not download the video for transcription."
   */
  it("resolves a pasted TikTok's bytes via RapidAPI and never invokes yt-dlp", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://www.tiktok.com/@kenkive/video/7651866235168099592",
      transcript: null,
    });
    resolveTikTokPlayableUrlMock.mockResolvedValue({
      url: "https://v16m-default.tiktokcdn.com/play.mp4",
      contentType: "video/mp4",
    });
    const fetchSpy = vi.fn(async (url: string) => {
      if (url === GROQ_URL) return groqResponse("tiktok transcript");
      if (url === "https://v16m-default.tiktokcdn.com/play.mp4")
        return mediaResponse();
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    const result = await transcribeFromMedia("v1");

    expect(result).toBe("tiktok transcript");
    // The whole point: the yt-dlp binary was never spawned for TikTok.
    expect(execFileMock).not.toHaveBeenCalled();
    // Two tiers, two quotas: "interactive" on the plan-wide tiktok-api23 daily
    // budget (a pasted-link transcript has a user waiting on it), but "bulk" on
    // the scarce download-endpoint quota so transcripts can never starve the
    // playback path that shares it.
    expect(resolveTikTokPlayableUrlMock).toHaveBeenCalledWith(
      "https://www.tiktok.com/@kenkive/video/7651866235168099592",
      "test-rapidapi-key",
      "interactive",
      "bulk",
    );
  });

  it("retries the resolve, then FALLS THROUGH to yt-dlp rather than throwing early", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://www.tiktok.com/@a/video/1",
      transcript: null,
    });
    // Every resolve attempt fails (the endpoint's transient 204/403).
    resolveTikTokPlayableUrlMock.mockResolvedValue(null);
    ytDlpBehavior = (cb) => cb(null, "", "");
    ytDlpFile = { name: "media.mp4", bytes: Buffer.from([1, 2, 3, 4]) };
    const fetchSpy = vi.fn(async (url: string) =>
      url === GROQ_URL ? groqResponse("via yt-dlp") : htmlResponse(),
    );
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    const result = await transcribeFromMedia("v1");

    // Fell through instead of throwing — nothing that worked before is worse.
    expect(result).toBe("via yt-dlp");
    expect(execFileMock).toHaveBeenCalled();
    // The retry loop is load-bearing: ONE resolve call succeeds only ~31% of
    // the time, so collapsing this to a single attempt would re-break TikTok.
    // It is deliberately SHORTER than playback's five, because each attempt is
    // a billed call against a 500-per-window quota playback also needs.
    expect(resolveTikTokPlayableUrlMock).toHaveBeenCalledTimes(
      TIKTOK_TRANSCRIPT_RESOLVE_ATTEMPTS,
    );
    expect(TIKTOK_TRANSCRIPT_RESOLVE_ATTEMPTS).toBeLessThan(5);
  });

  it("refuses with a READABLE note, not a download error, when the bulk download quota is spent", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://www.tiktok.com/@a/video/1",
      transcript: null,
    });
    checkDownloadBudgetMock.mockResolvedValue({
      allowed: false,
      spent: 400,
      limit: 500,
      fromHeaders: true,
    });
    // yt-dlp cannot save it either (the production reality for TikTok).
    ytDlpBehavior = (cb) => cb(new Error("nope"), "", "");
    ytDlpFile = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => htmlResponse()) as unknown as typeof fetch,
    );

    await expect(transcribeFromMedia("v1")).rejects.toThrow(
      TIKTOK_DOWNLOAD_QUOTA_MESSAGE,
    );
    // Refused BEFORE spending anything: not one resolve call was made.
    expect(resolveTikTokPlayableUrlMock).not.toHaveBeenCalled();
    // And it is a quota message, not the generic "could not download" one.
    expect(TIKTOK_DOWNLOAD_QUOTA_MESSAGE).not.toMatch(/could not download/i);
    expect(TIKTOK_DOWNLOAD_QUOTA_MESSAGE).toMatch(/try this link again later/i);
  });

  it("stays silent about the quota when yt-dlp still delivers the bytes", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://www.tiktok.com/@a/video/1",
      transcript: null,
    });
    checkDownloadBudgetMock.mockResolvedValue({
      allowed: false,
      spent: 400,
      limit: 500,
      fromHeaders: true,
    });
    ytDlpBehavior = (cb) => cb(null, "", "");
    ytDlpFile = { name: "media.mp4", bytes: Buffer.from([1, 2, 3, 4]) };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === GROQ_URL ? groqResponse("rescued") : htmlResponse(),
      ) as unknown as typeof fetch,
    );

    expect(await transcribeFromMedia("v1")).toBe("rescued");
    expect(resolveTikTokPlayableUrlMock).not.toHaveBeenCalled();
  });

  it("Instagram keeps the yt-dlp path — the RapidAPI TikTok rung is never consulted", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://www.instagram.com/reel/ABC123/",
      transcript: null,
    });
    ytDlpBehavior = (cb) => cb(null, "", "");
    ytDlpFile = { name: "media.mp4", bytes: Buffer.from([1, 2, 3, 4]) };
    const fetchSpy = vi.fn(async (url: string) =>
      url === GROQ_URL ? groqResponse("ig transcript") : htmlResponse(),
    );
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    const result = await transcribeFromMedia("v1");

    expect(result).toBe("ig transcript");
    expect(execFileMock).toHaveBeenCalled();
    expect(resolveTikTokPlayableUrlMock).not.toHaveBeenCalled();
  });

  it("YouTube keeps the yt-dlp path — the RapidAPI TikTok rung is never consulted", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://www.youtube.com/watch?v=ABC123",
      transcript: null,
    });
    ytDlpBehavior = (cb) => cb(null, "", "");
    ytDlpFile = { name: "media.mp4", bytes: Buffer.from([1, 2, 3, 4]) };
    const fetchSpy = vi.fn(async (url: string) =>
      url === GROQ_URL ? groqResponse("yt transcript") : htmlResponse(),
    );
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    const result = await transcribeFromMedia("v1");

    expect(result).toBe("yt transcript");
    expect(execFileMock).toHaveBeenCalled();
    expect(resolveTikTokPlayableUrlMock).not.toHaveBeenCalled();
  });

  it("a cached transcript still short-circuits AHEAD of the RapidAPI rung (no call, no spend)", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://www.tiktok.com/@a/video/1",
      transcript: "already done",
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    expect(await transcribeFromMedia("v1")).toBe("already done");
    expect(resolveTikTokPlayableUrlMock).not.toHaveBeenCalled();
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it("a cross-table cache HIT short-circuits ahead of the RapidAPI rung too", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://www.tiktok.com/@a/video/1",
      transcript: null,
    });
    findCachedTranscriptMock.mockResolvedValue({ transcript: "cached" });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    expect(await transcribeFromMedia("v1")).toBe("cached");
    expect(resolveTikTokPlayableUrlMock).not.toHaveBeenCalled();
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it("an ASR budget denial on the TikTok path still throws AsrBudgetExhaustedError, never a download failure", async () => {
    prismaMock.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://www.tiktok.com/@a/video/1",
      transcript: null,
    });
    resolveTikTokPlayableUrlMock.mockResolvedValue({
      url: "https://v16m-default.tiktokcdn.com/play.mp4",
      contentType: "video/mp4",
    });
    reserveTranscriptionBudgetMock.mockRejectedValue(
      new AsrBudgetExhaustedError(new Date("2026-08-22T00:00:00Z")),
    );
    const fetchSpy = vi.fn(async () => mediaResponse());
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    await expect(transcribeFromMedia("v1")).rejects.toBeInstanceOf(
      AsrBudgetExhaustedError,
    );
    // Bytes WERE in hand — the reservation happens after the download, so this
    // must never be reported as "Could not download the video".
    expect(resolveTikTokPlayableUrlMock).toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
  });
});
