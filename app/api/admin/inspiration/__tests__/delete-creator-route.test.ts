/**
 * DELETE /api/admin/inspiration — targeted creator deletion.
 *
 * Regression coverage for the transcript-cache invalidation gap: deleting a
 * creator's videos used to leave any TranscriptCache row harvested FROM (or
 * produced by) those videos dangling forever — a cached transcript should
 * not outlive the content it came from (see
 * lib/inspiration/transcript-lookup.ts's invalidateCachedTranscriptsForSource).
 * This locks in that the DELETE handler now:
 *   - collects the deleted video ids BEFORE deleteMany (which doesn't return
 *     them);
 *   - evicts every TranscriptCache row sourced from those ids;
 *   - reports the evicted count in the response;
 *   - still deletes the creator + videos even when eviction finds nothing
 *     (the common case).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => adminAuthMock.requireAdmin(...args),
}));

vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: vi.fn(async () => ({ inspirationMaxScrapePerRun: 50 })),
}));

vi.mock("@/lib/queue", () => ({
  scrapeQueue: { add: vi.fn(async () => ({ id: "job-1" })) },
}));

const prismaMock = vi.hoisted(() => ({
  publicCreator: {
    findUnique: vi.fn(),
    delete: vi.fn(),
    findMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  publicCreatorVideo: {
    findMany: vi.fn(),
    deleteMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const invalidateCachedTranscriptsForSourceMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inspiration/transcript-lookup", () => ({
  invalidateCachedTranscriptsForSource: invalidateCachedTranscriptsForSourceMock,
}));

import { DELETE } from "@/app/api/admin/inspiration/route";

function req(body?: unknown) {
  return new NextRequest("http://localhost/api/admin/inspiration", {
    method: "DELETE",
    ...(body !== undefined
      ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }
      : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  adminAuthMock.requireAdmin.mockResolvedValue({ error: null });
  invalidateCachedTranscriptsForSourceMock.mockResolvedValue(0);
});

describe("DELETE /api/admin/inspiration — targeted deletion evicts TranscriptCache", () => {
  it("collects video ids BEFORE deleting them, then evicts TranscriptCache rows sourced from those ids", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue({
      id: "creator-1",
      username: "creatorx",
      platform: "INSTAGRAM",
      refreshTargets: [],
    });
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      { id: "pcv-1" },
      { id: "pcv-2" },
    ]);
    prismaMock.publicCreatorVideo.deleteMany.mockResolvedValue({ count: 2 });
    prismaMock.publicCreator.delete.mockResolvedValue({});
    invalidateCachedTranscriptsForSourceMock.mockResolvedValue(1);

    const res = await DELETE(req({ creatorId: "creator-1" }));
    const json = await res.json();

    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledWith({
      where: { creatorId: "creator-1" },
      select: { id: true },
    });
    expect(invalidateCachedTranscriptsForSourceMock).toHaveBeenCalledWith(
      "PUBLIC_CREATOR_VIDEO",
      ["pcv-1", "pcv-2"],
    );
    expect(json).toMatchObject({
      deletedVideos: 2,
      evictedTranscripts: 1,
    });

    // Ordering: the id lookup must happen before deleteMany wipes the rows —
    // otherwise there'd be nothing left to select ids from.
    const findManyOrder =
      prismaMock.publicCreatorVideo.findMany.mock.invocationCallOrder[0];
    const deleteManyOrder =
      prismaMock.publicCreatorVideo.deleteMany.mock.invocationCallOrder[0];
    expect(findManyOrder).toBeLessThan(deleteManyOrder);
  });

  it("still deletes the creator when no videos ever produced a cache entry (evictedTranscripts: 0)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue({
      id: "creator-2",
      username: "nocache",
      platform: "TIKTOK",
      refreshTargets: [],
    });
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([{ id: "pcv-9" }]);
    prismaMock.publicCreatorVideo.deleteMany.mockResolvedValue({ count: 1 });
    prismaMock.publicCreator.delete.mockResolvedValue({});
    invalidateCachedTranscriptsForSourceMock.mockResolvedValue(0);

    const res = await DELETE(req({ creatorId: "creator-2" }));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.evictedTranscripts).toBe(0);
    expect(prismaMock.publicCreator.delete).toHaveBeenCalledWith({
      where: { id: "creator-2" },
    });
  });

  it("404s for an unknown creatorId without touching TranscriptCache", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue(null);

    const res = await DELETE(req({ creatorId: "ghost" }));
    expect(res.status).toBe(404);
    expect(invalidateCachedTranscriptsForSourceMock).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.deleteMany).not.toHaveBeenCalled();
  });
});
