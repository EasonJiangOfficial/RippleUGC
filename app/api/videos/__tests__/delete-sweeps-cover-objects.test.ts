/**
 * DELETE /api/videos — a cover is a PREFIX now, not one object.
 *
 * Before covers could be zoomed, `Video.coverImagePath` was the only object a
 * cover ever had, and the delete handler removed exactly that key. Zooming
 * added two more shapes beside it:
 *   - `covers/<user>/<video>.src`, the UNCROPPED upload the picker re-crops
 *     from, so adjusting the zoom twice is not a crop of a crop;
 *   - `covers/<user>/<video>.<crop tag>.jpg`, one per framing the publish
 *     worker has rendered a picked frame at.
 * Deleting only `coverImagePath` would leave both behind forever, orphaned
 * under a video row that no longer exists.
 *
 * It stays BEST EFFORT, and that is the other half of this file: a bucket that
 * will not answer a LIST must not be able to stop a creator deleting their own
 * video. A stray cover is wasted bytes; a video that refuses to delete is a
 * support ticket.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));

const mockPrisma = vi.hoisted(() => ({
  video: { findFirst: vi.fn(), delete: vi.fn() },
  scheduledPost: { count: vi.fn(async () => 0) },
  postTarget: { count: vi.fn(async () => 0) },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const storage = vi.hoisted(() => ({
  deleteStorageObject: vi.fn(async () => {}),
  // The Video's own object now goes through `deleteVideoObject` (the original
  // PLUS the derived Instagram-compat sibling that no column stores). Routed
  // to the SAME spy, so every assertion below still sees the original's key.
  deleteVideoObject: vi.fn(async () => {}),
  deleteStorageObjects: vi.fn(async (_keys: string[]) => ({ deleted: 0, errors: [] })),
  listStorageObjects: vi.fn(async (_prefix: string, _max?: number) => [] as { key: string }[]),
}));
vi.mock("@/lib/storage", () => storage);

vi.mock("@/lib/review-link/token", () => ({
  revokeReviewLinksForVideo: vi.fn(async () => {}),
}));

import { DELETE } from "@/app/api/videos/route";

const COVERS = [
  { key: "covers/u1/vid-1.jpg" },
  { key: "covers/u1/vid-1.src" },
  { key: "covers/u1/vid-1.2500-2200-310-620.jpg" },
  { key: "covers/u1/vid-1.7250-1500-500-500.jpg" },
];

function del() {
  return DELETE(
    new NextRequest("https://app.example.com/api/videos?id=vid-1", {
      method: "DELETE",
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockPrisma.scheduledPost.count.mockResolvedValue(0);
  mockPrisma.postTarget.count.mockResolvedValue(0);
  mockPrisma.video.findFirst.mockResolvedValue({
    id: "vid-1",
    userId: "u1",
    storagePath: "videos/u1/clip.mp4",
    thumbnailPath: null,
    coverImagePath: "covers/u1/vid-1.jpg",
  });
  mockPrisma.video.delete.mockResolvedValue({});
  storage.listStorageObjects.mockResolvedValue([]);
});

describe("deleting a video takes every cover object with it", () => {
  it("sweeps the published bytes, the uncropped original AND every rendered crop", async () => {
    storage.listStorageObjects.mockResolvedValue(COVERS);
    const res = await del();

    expect(res.status).toBe(200);
    expect(storage.listStorageObjects).toHaveBeenCalledWith("covers/u1/vid-1", 100);
    expect(storage.deleteStorageObjects).toHaveBeenCalledWith(
      COVERS.map((o) => o.key),
    );
  });

  it("scopes the sweep to THIS user and THIS video, never a bare prefix", async () => {
    storage.listStorageObjects.mockResolvedValue(COVERS);
    await del();
    const prefix = storage.listStorageObjects.mock.calls[0]![0];
    expect(prefix).toBe("covers/u1/vid-1");
    // Built from the session user and the ownership-checked id — never from
    // the request, which is what keeps this route out of the storage-key
    // writer class.
    expect(prefix.startsWith("covers/u1/")).toBe(true);
  });

  it("still deletes the row when the bucket cannot list the prefix", async () => {
    storage.listStorageObjects.mockRejectedValue(new Error("S3 is having a day"));
    const res = await del();

    expect(res.status).toBe(200);
    expect(mockPrisma.video.delete).toHaveBeenCalledWith({ where: { id: "vid-1" } });
  });

  it("still deletes the row when the bulk delete itself fails", async () => {
    storage.listStorageObjects.mockResolvedValue(COVERS);
    storage.deleteStorageObjects.mockRejectedValue(new Error("nope"));
    const res = await del();

    expect(res.status).toBe(200);
    expect(mockPrisma.video.delete).toHaveBeenCalled();
  });

  it("falls back to the single stored key when the LIST comes back empty", async () => {
    // A bucket that lists nothing (eventual consistency, a stubbed client)
    // must not silently skip the one key we positively know about.
    storage.listStorageObjects.mockResolvedValue([]);
    await del();
    expect(storage.deleteStorageObject).toHaveBeenCalledWith("covers/u1/vid-1.jpg");
  });

  it("asks for nothing extra when the video never had a cover", async () => {
    mockPrisma.video.findFirst.mockResolvedValue({
      id: "vid-1",
      userId: "u1",
      storagePath: "videos/u1/clip.mp4",
      thumbnailPath: null,
      coverImagePath: null,
    });
    await del();
    // Only the source video object — and it goes through `deleteVideoObject`,
    // which also takes the derived Instagram-compat sibling with it. Nothing
    // else is asked for: no cover key, no prefix sweep.
    expect(storage.deleteVideoObject).toHaveBeenCalledTimes(1);
    expect(storage.deleteVideoObject).toHaveBeenCalledWith("videos/u1/clip.mp4");
    expect(storage.deleteStorageObject).not.toHaveBeenCalled();
  });
});
