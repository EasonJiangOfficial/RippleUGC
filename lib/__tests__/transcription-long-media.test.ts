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
// yt-dlp must never be reached in these cases; a call fails the test loudly.
vi.mock("child_process", () => ({ execFile: h.execFile }));

import { transcribeFromMedia, MEDIA_TOO_LARGE_MESSAGE } from "@/lib/transcription";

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
