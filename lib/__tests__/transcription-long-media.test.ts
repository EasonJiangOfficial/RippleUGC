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
}));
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
  persistMediaUrl,
  resolveTranscriptionBytes,
  sweepStaleTranscriptionTempDirs,
  STALE_TRANSCRIBE_TEMP_DIR_MS,
} from "@/lib/transcription";
import { ASR_DIRECT_UPLOAD_MAX_BYTES } from "@/lib/groq-transcription";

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

  it("says the video is too large (not 'could not download') when it is over the worker's 1 GiB cap", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(new Uint8Array(8), {
          status: 200,
          headers: { "content-type": "video/mp4", "content-length": String(2 * 1024 * MB) },
        }),
      ),
    );
    await expect(transcribeFromMedia("v-huge")).rejects.toThrow(MEDIA_TOO_LARGE_MESSAGE);
    expect(h.reserve).not.toHaveBeenCalled();
    expect(h.execFile).not.toHaveBeenCalled();
  });
});

describe("an oversize TikTok: the route's paid resolve is reused by the worker", () => {
  it("route stores the resolved url on the row; the worker's ladder uses the mediaUrl rung and makes NO RapidAPI call", async () => {
    process.env.RAPIDAPI_KEY = "rapid-test";
    const PLAY = "https://v16m.tiktokcdn-us.com/abc123/video.mp4";
    // One TrendVideo row, held in memory, as the route and worker see it.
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

    // ── The route's inline ladder (the exact call app/api/transcribe makes),
    // then the write it makes before enqueueing (wiring: route.test.ts).
    const inline = await resolveTranscriptionBytes(row, {
      allowYtDlp: false,
      maxBytes: ASR_DIRECT_UPLOAD_MAX_BYTES,
    });
    expect(inline).toMatchObject({ bytes: null, oversize: true, sourceUrl: PLAY });
    expect(h.resolveTikTokPlayableUrl).toHaveBeenCalledTimes(1);
    await persistMediaUrl("v-tt", ReferenceVideoType.TREND_VIDEO, inline.sourceUrl!);
    expect(row.mediaUrl).toBe(PLAY);

    // ── The worker job.
    h.resolveTikTokPlayableUrl.mockClear();
    h.checkTikTokDownloadBudget.mockClear();
    h.transcribeLargeMediaFile.mockResolvedValue({ text: "creatine talk", durationSec: 316 });

    await expect(transcribeFromMedia("v-tt", ReferenceVideoType.TREND_VIDEO)).resolves.toBe(
      "creatine talk",
    );
    expect(h.resolveTikTokPlayableUrl).not.toHaveBeenCalled();
    expect(h.checkTikTokDownloadBudget).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([PLAY, PLAY]);
    expect(row.transcript).toBe("creatine talk");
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
