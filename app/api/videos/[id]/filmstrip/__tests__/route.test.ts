/**
 * GET /api/videos/[id]/filmstrip — a FAILED render is not the answer forever.
 *
 * Found live 2026-10-23: every filmstrip job had died to the worker's static
 * ffmpeg segfaulting on DNS, and the retained failed job kept answering
 * `failed` for those videos after any fix. A failed job older than the
 * cooldown is re-queued; a fresh one is still reported as failed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockFindVideo = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { video: { findFirst: mockFindVideo } },
}));

vi.mock("@/lib/storage", () => ({
  listStorageObjects: vi.fn(async () => []),
  getPublicUrl: (p: string) => `https://cdn.example.com/${p}`,
}));

const mockQueue = vi.hoisted(() => ({
  getJob: vi.fn(),
  enqueueFilmstrip: vi.fn(async () => {}),
}));
vi.mock("@/lib/queue", () => ({
  filmstripQueue: { getJob: mockQueue.getJob },
  filmstripJobId: (id: string) => `filmstrip-${id}`,
  enqueueFilmstrip: mockQueue.enqueueFilmstrip,
}));

import { GET } from "../route";

const ctx = { params: Promise.resolve({ id: "vid-1" }) };
const req = () => new NextRequest("https://app.example.com/api/videos/vid-1/filmstrip");

function failedJob(finishedOn: number, data: Record<string, unknown> = { videoId: "vid-1" }) {
  return { getState: async () => "failed", finishedOn, returnvalue: null, data };
}

const HOUR_AGO = () => Date.now() - 60 * 60_000;

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockFindVideo.mockResolvedValue({ id: "vid-1", clipsDeletedAt: null });
});

describe("filmstrip route — failed renders", () => {
  it("re-queues a failed render older than the cooldown and reports pending", async () => {
    mockQueue.getJob.mockResolvedValue(failedJob(Date.now() - 60 * 60_000));
    const res = await GET(req(), ctx);
    expect(await res.json()).toEqual({ status: "pending" });
    // The re-queue counts itself, so the cap below can stop it.
    expect(mockQueue.enqueueFilmstrip).toHaveBeenCalledWith("vid-1", 1);
  });

  it("counts on from the job's own rerun number", async () => {
    mockQueue.getJob.mockResolvedValue(failedJob(HOUR_AGO(), { videoId: "vid-1", reruns: 1 }));
    const res = await GET(req(), ctx);
    expect(await res.json()).toEqual({ status: "pending" });
    expect(mockQueue.enqueueFilmstrip).toHaveBeenCalledWith("vid-1", 2);
  });

  it("stops re-queueing a source that has failed every rerun", async () => {
    mockQueue.getJob.mockResolvedValue(failedJob(HOUR_AGO(), { videoId: "vid-1", reruns: 3 }));
    const res = await GET(req(), ctx);
    expect(await res.json()).toEqual({ status: "failed", reason: "render-failed" });
    expect(mockQueue.enqueueFilmstrip).not.toHaveBeenCalled();
  });

  it("still refuses a render that JUST failed, so polls do not loop it", async () => {
    mockQueue.getJob.mockResolvedValue(failedJob(Date.now() - 5_000));
    const res = await GET(req(), ctx);
    expect(await res.json()).toEqual({ status: "failed", reason: "render-failed" });
    expect(mockQueue.enqueueFilmstrip).not.toHaveBeenCalled();
  });
});

describe("filmstrip route — a posted video whose file was swept", () => {
  it("says the file is gone, and queues nothing", async () => {
    mockFindVideo.mockResolvedValue({ id: "vid-1", clipsDeletedAt: new Date("2026-10-01") });
    const res = await GET(req(), ctx);
    expect(await res.json()).toEqual({ status: "failed", reason: "missing-source" });
    expect(mockQueue.getJob).not.toHaveBeenCalled();
    expect(mockQueue.enqueueFilmstrip).not.toHaveBeenCalled();
  });
});
