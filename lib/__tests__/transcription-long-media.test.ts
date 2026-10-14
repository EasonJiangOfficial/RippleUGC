/**
 * lib/transcription.ts — the WORKER path for media over Groq's upload limit.
 *
 * Owner: "for ripple transcriptor for longer vidoes it doesnt work". The
 * worker used to hold the whole download in memory (capped at 100 MB) and
 * upload it whole; Groq resets anything over 25 MB. Now a download past
 * 24 MB spills to a temp file, goes through ffmpeg (lib/asr/extract-audio,
 * mocked here — its own test drives the real binary), the budget is
 * reconciled ONCE with the real total duration, and the temp dir is removed.
 *
 * Real fetch Responses and the real filesystem: nothing here mocks fs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { stat, access } from "node:fs/promises";

const h = vi.hoisted(() => ({
  prisma: {
    publicCreatorVideo: { findUnique: vi.fn(), update: vi.fn() },
    trendVideo: { findUnique: vi.fn(), update: vi.fn() },
    usageMonthly: { upsert: vi.fn() },
  },
  reserve: vi.fn(),
  release: vi.fn(),
  reconcile: vi.fn(),
  transcribeLargeMediaFile: vi.fn(),
  execFile: vi.fn(),
  resolveTikTokPlayableUrl: vi.fn(),
  checkTikTokDownloadBudget: vi.fn(),
  /** Set to make the spool `open` fail (a full disk). */
  openFail: null as Error | null,
}));
vi.mock("fs/promises", async () => {
  const actual = await vi.importActual<typeof import("fs/promises")>("fs/promises");
  return {
    ...actual,
    open: (async (...args: Parameters<typeof actual.open>) => {
      if (h.openFail) throw h.openFail;
      return actual.open(...args);
    }) as typeof actual.open,
  };
});
vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));
vi.mock("@/lib/inspiration/transcript-lookup", () => ({
  findCachedTranscript: vi.fn().mockResolvedValue(null),
  saveCachedTranscript: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/inspiration/native-captions", () => ({
  fetchNativeCaptionTranscript: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/transcribe-budget", async () => ({
  ...(await vi.importActual<typeof import("@/lib/transcribe-budget")>("@/lib/transcribe-budget")),
  reserveTranscriptionBudget: h.reserve,
}));
vi.mock("@/lib/asr/extract-audio", () => ({
  transcribeLargeMediaFile: h.transcribeLargeMediaFile,
}));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  resolveTikTokPlayableUrl: h.resolveTikTokPlayableUrl,
}));
vi.mock("@/lib/scrape/tiktok-download-budget", () => ({
  checkTikTokDownloadBudget: h.checkTikTokDownloadBudget,
}));
// yt-dlp must never be reached in these cases; a call fails the test loudly.
vi.mock("child_process", () => ({ execFile: h.execFile }));

import { ReferenceVideoType } from "@prisma/client";
import {
  transcribeFromMedia,
  MEDIA_TOO_LARGE_MESSAGE,
  WORKER_MAX_MEDIA_BYTES,
  resolveTranscriptionBytes,
  sweepStaleTranscriptionTempDirs,
  STALE_TRANSCRIBE_TEMP_DIR_MS,
  transcribeJobError,
} from "@/lib/transcription";
import { UnrecoverableError } from "bullmq";
import { transcribeFailureCopy } from "@/lib/inspiration/transcribe-failure-copy";
import { ASR_DIRECT_UPLOAD_MAX_BYTES, EmptyTranscriptError } from "@/lib/groq-transcription";

const MB = 1024 * 1024;
const GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const MEDIA_URL = "https://cdn.example/long.mp4";

/** A real streaming video response of `bytes`, in 1 MB chunks, no Content-Length. */
function videoResponse(bytes: number): Response {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent >= bytes) return c.close();
      const n = Math.min(MB, bytes - sent);
      sent += n;
      c.enqueue(new Uint8Array(n).fill(7));
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "video/mp4" } });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GROQ_API_KEY = "gsk_test";
  delete process.env.RAPIDAPI_KEY;
  h.prisma.publicCreatorVideo.findUnique.mockResolvedValue({
    mediaUrl: MEDIA_URL,
    postUrl: "https://www.youtube.com/shorts/long1",
    transcript: null,
  });
  h.prisma.publicCreatorVideo.update.mockResolvedValue({});
  h.prisma.usageMonthly.upsert.mockResolvedValue({});
  h.release.mockResolvedValue(undefined);
  h.reconcile.mockResolvedValue(undefined);
  h.reserve.mockResolvedValue({ release: h.release, reconcile: h.reconcile });
  h.execFile.mockImplementation(() => {
    throw new Error("yt-dlp must not run");
  });
  h.checkTikTokDownloadBudget.mockResolvedValue({ allowed: true, spent: 0, limit: 500 });
});

describe("transcribeFromMedia — media over the 24 MB direct-upload limit", () => {
  it("spills the download to a temp file, transcribes it through ffmpeg, reconciles once with the real total, and cleans up", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === MEDIA_URL) return videoResponse(25 * MB);
      throw new Error(`unexpected fetch ${url}`); // never a direct Groq upload
    });
    vi.stubGlobal("fetch", fetchMock);

    let seen: { path: string; workDir: string; size: number } | null = null;
    h.transcribeLargeMediaFile.mockImplementation(async (path: string, workDir: string) => {
      seen = { path, workDir, size: (await stat(path)).size };
      return { text: "the whole fifteen minute talk", durationSec: 927 };
    });

    const out = await transcribeFromMedia("v-long");

    expect(out).toBe("the whole fifteen minute talk");
    expect(seen).not.toBeNull();
    expect(seen!.size).toBe(25 * MB);
    expect(seen!.path.startsWith(seen!.workDir)).toBe(true);
    // Charged once, with Groq's real total duration.
    expect(h.reserve).toHaveBeenCalledTimes(1);
    expect(h.reconcile).toHaveBeenCalledTimes(1);
    expect(h.reconcile).toHaveBeenCalledWith(927);
    expect(h.release).not.toHaveBeenCalled();
    expect(h.prisma.publicCreatorVideo.update).toHaveBeenCalledWith({
      where: { id: "v-long" },
      data: { transcript: "the whole fifteen minute talk" },
    });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([MEDIA_URL]);
    // The temp dir (and the 25 MB file in it) is gone.
    await expect(access(seen!.workDir)).rejects.toThrow();
  });

  it("releases the reservation and still cleans up when the long-media transcription fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => videoResponse(25 * MB)));
    let workDir = "";
    h.transcribeLargeMediaFile.mockImplementation(async (_p: string, dir: string) => {
      workDir = dir;
      throw new Error("Audio extraction failed: corrupt input");
    });

    await expect(transcribeFromMedia("v-long")).rejects.toThrow("Audio extraction failed");
    expect(h.release).toHaveBeenCalledTimes(1);
    expect(h.reconcile).not.toHaveBeenCalled();
    await expect(access(workDir)).rejects.toThrow();
  });

  it("keeps today's direct upload (no ffmpeg) for media of 24 MB and under", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url === GROQ_URL
        ? new Response(JSON.stringify({ text: "short clip", duration: 40 }), { status: 200 })
        : videoResponse(2 * MB),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(transcribeFromMedia("v-short")).resolves.toBe("short clip");
    expect(h.transcribeLargeMediaFile).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([MEDIA_URL, GROQ_URL]);
    expect(h.reconcile).toHaveBeenCalledWith(40);
  });

  it("says the video is too large (not 'could not download') when it is over the worker's 500 MB cap, and releases the connection", async () => {
    expect(WORKER_MAX_MEDIA_BYTES).toBe(500 * MB);
    const huge = new Response(new Uint8Array(8), {
      status: 200,
      headers: { "content-type": "video/mp4", "content-length": String(501 * MB) },
    });
    vi.stubGlobal("fetch", vi.fn(async () => huge));
    await expect(transcribeFromMedia("v-huge")).rejects.toThrow(MEDIA_TOO_LARGE_MESSAGE);
    // The body was cancelled, not left open for GC.
    expect(huge.bodyUsed).toBe(true);
    expect(h.reserve).not.toHaveBeenCalled();
    expect(h.execFile).not.toHaveBeenCalled();
  });
});

describe("an oversize TikTok: the route's paid resolve reaches the worker in the job data", () => {
  it("exactly ONE RapidAPI resolve: the worker tries the job's hint first and makes none; the row is never written", async () => {
    process.env.RAPIDAPI_KEY = "rapid-test";
    const PLAY = "https://v16m.tiktokcdn-us.com/abc123/video.mp4";
    const row = {
      mediaUrl: null as string | null,
      postUrl: "https://www.tiktok.com/@hubermanlab/video/7536363030020361527",
      transcript: null as string | null,
    };
    h.prisma.trendVideo.findUnique.mockImplementation(async () => ({ ...row }));
    h.prisma.trendVideo.update.mockImplementation(async ({ data }: { data: Partial<typeof row> }) =>
      Object.assign(row, data),
    );
    h.resolveTikTokPlayableUrl.mockResolvedValue({ url: PLAY, contentType: "video/mp4" });
    const fetchMock = vi.fn(async (url: string) => {
      if (url !== PLAY) throw new Error(`unexpected fetch ${url}`);
      // 35.4 MB, like the measured @hubermanlab reel; declared up front.
      return new Response(videoResponse(35 * MB).body, {
        status: 200,
        headers: { "content-type": "video/mp4", "content-length": String(35 * MB) },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    // ── The route's inline ladder (the exact call app/api/transcribe makes).
    // Its job-data wiring is pinned in route.test.ts.
    const inline = await resolveTranscriptionBytes(row, {
      allowYtDlp: false,
      maxBytes: ASR_DIRECT_UPLOAD_MAX_BYTES,
    });
    expect(inline).toMatchObject({ bytes: null, oversize: true, sourceUrl: PLAY });
    const jobData = { videoId: "v-tt", referenceType: ReferenceVideoType.TREND_VIDEO, hintMediaUrl: inline.sourceUrl! };

    // ── The worker job, from that job data.
    h.transcribeLargeMediaFile.mockResolvedValue({ text: "creatine talk", durationSec: 316 });
    await expect(
      transcribeFromMedia(jobData.videoId, jobData.referenceType, { hintMediaUrl: jobData.hintMediaUrl }),
    ).resolves.toBe("creatine talk");

    expect(h.resolveTikTokPlayableUrl).toHaveBeenCalledTimes(1); // the route's, only
    expect(h.checkTikTokDownloadBudget).toHaveBeenCalledTimes(1); // the route's, only
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([PLAY, PLAY]);
    // The row got its transcript and NOTHING else: no CDN url stored.
    expect(row).toEqual({ ...row, mediaUrl: null, transcript: "creatine talk" });
    for (const call of h.prisma.trendVideo.update.mock.calls) {
      expect(call[0].data).not.toHaveProperty("mediaUrl");
    }
  });

  it("an expired hint falls through to the normal rungs (one more resolve, as before the hint existed)", async () => {
    process.env.RAPIDAPI_KEY = "rapid-test";
    const FRESH = "https://v16m.tiktokcdn-us.com/fresh/video.mp4";
    h.prisma.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: null,
      postUrl: "https://www.tiktok.com/@a/video/1",
      transcript: null,
    });
    h.resolveTikTokPlayableUrl.mockResolvedValue({ url: FRESH, contentType: "video/mp4" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === GROQ_URL) return new Response(JSON.stringify({ text: "ok", duration: 9 }));
        if (url === FRESH) return videoResponse(MB);
        return new Response("gone", { status: 403 }); // the expired hint
      }),
    );
    await expect(
      transcribeFromMedia("v1", undefined, { hintMediaUrl: "https://v16m.tiktokcdn-us.com/old.mp4" }),
    ).resolves.toBe("ok");
    expect(h.resolveTikTokPlayableUrl).toHaveBeenCalledTimes(1);
  });
});

describe("metering a failed transcription (F8)", () => {
  it("books the seconds of the pieces Groq processed before piece N failed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => videoResponse(25 * MB)));
    h.transcribeLargeMediaFile.mockRejectedValue(
      Object.assign(new Error("Transcription service error (500)"), { processedSec: 2400 }),
    );
    await expect(transcribeFromMedia("v-long")).rejects.toThrow("(500)");
    expect(h.reconcile).toHaveBeenCalledWith(2400);
    expect(h.release).not.toHaveBeenCalled();
  });

  it("books Groq's duration when it processed the clip but found (or kept) no speech", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => videoResponse(25 * MB)));
    h.transcribeLargeMediaFile.mockRejectedValue(new EmptyTranscriptError(200.02));
    await expect(transcribeFromMedia("v-long")).rejects.toThrow(/No transcript/);
    expect(h.reconcile).toHaveBeenCalledWith(200.02);
    expect(h.release).not.toHaveBeenCalled();
  });

  it("still releases when Groq processed nothing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => videoResponse(25 * MB)));
    h.transcribeLargeMediaFile.mockRejectedValue(new Error("Audio extraction failed: x"));
    await expect(transcribeFromMedia("v-long")).rejects.toThrow("Audio extraction failed");
    expect(h.release).toHaveBeenCalledTimes(1);
    expect(h.reconcile).not.toHaveBeenCalled();
  });
});

describe("downloadMedia on the worker spool path (F9)", () => {
  it("a spool write error (ENOSPC) FAILS the job instead of falling through to a paid rung", async () => {
    process.env.RAPIDAPI_KEY = "rapid-test";
    h.prisma.publicCreatorVideo.findUnique.mockResolvedValue({
      mediaUrl: MEDIA_URL,
      postUrl: "https://www.tiktok.com/@a/video/1",
      transcript: null,
    });
    vi.stubGlobal("fetch", vi.fn(async () => videoResponse(25 * MB)));
    h.openFail = Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    try {
      await expect(transcribeFromMedia("v-full")).rejects.toThrow(/Could not write the download to disk: ENOSPC/);
    } finally {
      h.openFail = null;
    }
    expect(h.resolveTikTokPlayableUrl).not.toHaveBeenCalled();
    expect(h.reserve).not.toHaveBeenCalled();
  });

  it("gives the worker download a timeout signal; the inline route's download has none", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url === GROQ_URL ? new Response(JSON.stringify({ text: "x", duration: 1 })) : videoResponse(MB),
    );
    vi.stubGlobal("fetch", fetchMock);
    await transcribeFromMedia("v-short");
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toHaveProperty("signal");

    fetchMock.mockClear();
    await resolveTranscriptionBytes(
      { mediaUrl: MEDIA_URL, postUrl: "https://www.youtube.com/shorts/x" },
      { allowYtDlp: false, maxBytes: ASR_DIRECT_UPLOAD_MAX_BYTES },
    );
    expect((fetchMock.mock.calls[0] as unknown[])[1]).not.toHaveProperty("signal");
  });
});

describe("sweepStaleTranscriptionTempDirs — worker boot cleanup", () => {
  const NOW = 1_760_000_000_000;
  function fakeFs(entries: Record<string, { ageMs: number; dir?: boolean }>) {
    const removed: string[] = [];
    return {
      removed,
      deps: {
        dir: "/tmp",
        now: () => NOW,
        readdir: vi.fn(async () => Object.keys(entries)),
        stat: vi.fn(async (path: string) => {
          const e = entries[path.slice("/tmp/".length)];
          if (!e) throw new Error("ENOENT");
          return { mtimeMs: NOW - e.ageMs, isDirectory: () => e.dir !== false };
        }),
        rm: vi.fn(async (path: string) => {
          removed.push(path);
        }),
      },
    };
  }

  it("removes only transcription dirs older than an hour, and returns the count", async () => {
    const hour = STALE_TRANSCRIBE_TEMP_DIR_MS;
    const { deps, removed } = fakeFs({
      "rt-asr-old": { ageMs: hour + 1 },
      "rt-transcribe-old": { ageMs: 3 * hour },
      "rt-asr-live": { ageMs: hour - 1_000 }, // a job may still own it
      "rt-asr-file": { ageMs: 5 * hour, dir: false },
      "rippleugc-transcode": { ageMs: 9 * hour }, // not ours
      "other-old": { ageMs: 9 * hour },
    });
    await expect(sweepStaleTranscriptionTempDirs(deps)).resolves.toBe(2);
    expect(removed.sort()).toEqual(["/tmp/rt-asr-old", "/tmp/rt-transcribe-old"]);
  });

  it("never throws: an unreadable tmp dir or a failing rm is skipped", async () => {
    await expect(
      sweepStaleTranscriptionTempDirs({
        dir: "/tmp",
        readdir: vi.fn(async () => {
          throw new Error("EACCES");
        }),
      }),
    ).resolves.toBe(0);

    const { deps } = fakeFs({ "rt-asr-a": { ageMs: 2 * STALE_TRANSCRIBE_TEMP_DIR_MS }, "rt-asr-b": { ageMs: 2 * STALE_TRANSCRIBE_TEMP_DIR_MS } });
    deps.rm.mockRejectedValueOnce(new Error("EBUSY"));
    await expect(sweepStaleTranscriptionTempDirs(deps)).resolves.toBe(1);
  });
});

describe("transcribeJobError — a no-speech result does not retry", () => {
  it("turns EmptyTranscriptError into an UnrecoverableError with the SAME message (the dead-job copy still says no speech)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => videoResponse(25 * MB)));
    h.transcribeLargeMediaFile.mockRejectedValue(new EmptyTranscriptError(200.02));
    const thrown = await transcribeFromMedia("v-silent").catch((e: unknown) => e);

    const jobErr = transcribeJobError(thrown);
    expect(jobErr).toBeInstanceOf(UnrecoverableError);
    expect((jobErr as Error).message).toBe("No transcript could be extracted from the audio");
    // What BullMQ stores as failedReason, read back by /api/transcribe:
    expect(transcribeFailureCopy((jobErr as Error).message)).toBe(
      "We couldn't hear any speech in this video.",
    );
  });

  it("leaves every other failure retryable, untouched", () => {
    const groq500 = new Error("Transcription service error (500)");
    expect(transcribeJobError(groq500)).toBe(groq500);
    expect(transcribeJobError(groq500)).not.toBeInstanceOf(UnrecoverableError);
  });
});

describe("downloadMedia releases the connection on every early exit", () => {
  function fakeResponse(init: { ok: boolean; status: number; contentType: string; reader?: unknown }) {
    const cancel = vi.fn(async () => {});
    return {
      cancel,
      response: {
        ok: init.ok,
        status: init.status,
        headers: { get: (k: string) => (k === "content-type" ? init.contentType : null) },
        body: { cancel, getReader: () => init.reader },
      } as unknown as Response,
    };
  }

  it("cancels the body on a non-ok status and on an HTML page", async () => {
    for (const init of [
      { ok: false, status: 403, contentType: "video/mp4" },
      { ok: true, status: 200, contentType: "text/html; charset=utf-8" },
    ]) {
      const { response, cancel } = fakeResponse(init);
      vi.stubGlobal("fetch", vi.fn(async () => response));
      const out = await resolveTranscriptionBytes(
        { mediaUrl: MEDIA_URL, postUrl: "https://www.youtube.com/shorts/x" },
        { allowYtDlp: false },
      );
      expect(out.bytes).toBeNull();
      expect(cancel).toHaveBeenCalledTimes(1);
    }
  });

  it("cancels the reader before a mid-stream spool write error fails the job", async () => {
    const readerCancel = vi.fn(async () => {});
    let reads = 0;
    const reader = {
      read: async () =>
        reads++ < 2 ? { done: false, value: new Uint8Array(13 * MB) } : { done: true, value: undefined },
      cancel: readerCancel,
    };
    const { response } = fakeResponse({ ok: true, status: 200, contentType: "video/mp4", reader });
    vi.stubGlobal("fetch", vi.fn(async () => response));
    h.openFail = Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    try {
      await expect(transcribeFromMedia("v-full")).rejects.toThrow(/Could not write the download to disk/);
    } finally {
      h.openFail = null;
    }
    expect(readerCancel).toHaveBeenCalledTimes(1);
    expect(h.reserve).not.toHaveBeenCalled();
  });
});
