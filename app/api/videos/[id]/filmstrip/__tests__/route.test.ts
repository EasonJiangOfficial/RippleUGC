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

vi.mock("@/lib/prisma", () => ({
  prisma: { video: { findFirst: vi.fn(async () => ({ id: "vid-1" })) } },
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

function failedJob(finishedOn: number) {
  return { getState: async () => "failed", finishedOn, returnvalue: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
});

describe("filmstrip route — failed renders", () => {
  it("re-queues a failed render older than the cooldown and reports pending", async () => {
    mockQueue.getJob.mockResolvedValue(failedJob(Date.now() - 60 * 60_000));
    const res = await GET(req(), ctx);
    expect(await res.json()).toEqual({ status: "pending" });
    expect(mockQueue.enqueueFilmstrip).toHaveBeenCalledWith("vid-1");
  });

  it("still refuses a render that JUST failed, so polls do not loop it", async () => {
    mockQueue.getJob.mockResolvedValue(failedJob(Date.now() - 5_000));
    const res = await GET(req(), ctx);
    expect(await res.json()).toEqual({ status: "failed", reason: "render-failed" });
    expect(mockQueue.enqueueFilmstrip).not.toHaveBeenCalled();
  });
});
