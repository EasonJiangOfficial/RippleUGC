/**
 * POST /api/videos/[id]/cover — the ONLY writer of the two cover columns.
 *
 * The invariant it must never break: `coverImagePath` and `coverFrameMs` are
 * mutually exclusive. A row carrying both would hand the publish layer an
 * ambiguous media item, and PFM's `SocialPostMediaDto` would then receive both
 * `thumbnail_url` and `thumbnail_timestamp_ms`. So every write asserted here
 * checks BOTH columns, not just the one it set.
 *
 * Also pinned: the route never accepts a storage key. The key is derived from
 * the session user and the ownership-checked video id, which is what keeps
 * this route out of the storage-key-writer class entirely.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));

const mockPrisma = vi.hoisted(() => ({
  video: { findFirst: vi.fn(), update: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockStorage = vi.hoisted(() => ({
  uploadBuffer: vi.fn(async () => {}),
  deleteStorageObject: vi.fn(async () => {}),
}));
vi.mock("@/lib/storage", () => ({
  uploadBuffer: mockStorage.uploadBuffer,
  deleteStorageObject: mockStorage.deleteStorageObject,
  getPublicUrl: (p: string) => `https://cdn.example.com/${p}`,
}));

import { POST, GET } from "../route";

const ctx = { params: Promise.resolve({ id: "vid-1" }) };

function jsonReq(body: unknown) {
  return new NextRequest("https://app.example.com/api/videos/vid-1/cover", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockPrisma.video.findFirst.mockResolvedValue({
    id: "vid-1",
    coverImagePath: null,
    coverFrameMs: null,
    durationSec: 30,
  });
  mockPrisma.video.update.mockImplementation(async ({ data }: never) => data);
});

describe("cover route", () => {
  it("reports no cover for a video nobody has set one on", async () => {
    mockPrisma.video.findFirst.mockResolvedValue({
      coverImagePath: null,
      coverFrameMs: null,
    });
    const res = await GET(
      new NextRequest("https://app.example.com/api/videos/vid-1/cover"),
      ctx,
    );
    expect(await res.json()).toEqual({ frameMs: null, imageUrl: null });
  });

  it("setting a frame clears any uploaded image", async () => {
    mockPrisma.video.findFirst.mockResolvedValue({
      id: "vid-1",
      coverImagePath: "covers/u1/vid-1.jpg",
      coverFrameMs: null,
      durationSec: 30,
    });
    const res = await POST(jsonReq({ frameMs: 1500 }), ctx);
    expect(res.status).toBe(200);
    const data = mockPrisma.video.update.mock.calls[0][0].data;
    expect(data).toEqual({ coverFrameMs: 1500, coverImagePath: null });
    // The now-unreferenced object is removed.
    expect(mockStorage.deleteStorageObject).toHaveBeenCalledWith(
      "covers/u1/vid-1.jpg",
    );
  });

  it("uploading an image clears any chosen frame and mints its own key", async () => {
    mockPrisma.video.findFirst.mockResolvedValue({
      id: "vid-1",
      coverImagePath: null,
      coverFrameMs: 2000,
      durationSec: 30,
    });
    const form = new FormData();
    form.append(
      "cover",
      new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
      "c.png",
    );
    const res = await POST(
      new NextRequest("https://app.example.com/api/videos/vid-1/cover", {
        method: "POST",
        body: form,
      }),
      ctx,
    );
    expect(res.status).toBe(200);
    const data = mockPrisma.video.update.mock.calls[0][0].data;
    expect(data).toEqual({
      coverImagePath: "covers/u1/vid-1.jpg",
      coverFrameMs: null,
    });
    // The key is built from the session user and the video id, never taken
    // from the request.
    expect(mockStorage.uploadBuffer).toHaveBeenCalledWith(
      "covers/u1/vid-1.jpg",
      expect.anything(),
      "image/png",
    );
  });

  it("clearing removes both columns", async () => {
    await POST(jsonReq({ clear: true }), ctx);
    expect(mockPrisma.video.update.mock.calls[0][0].data).toEqual({
      coverImagePath: null,
      coverFrameMs: null,
    });
  });

  it("refuses a frame past the end of the video", async () => {
    const res = await POST(jsonReq({ frameMs: 999_000 }), ctx);
    expect(res.status).toBe(400);
    expect(mockPrisma.video.update).not.toHaveBeenCalled();
  });

  // REGRESSION: a rejected frame must not destroy the uploaded cover.
  //
  // The route used to delete the stored object BEFORE validating the frame, so
  // this 400 returned with the bytes already gone and `coverImagePath` still
  // pointing at them. Storage is not versioned, so the creator's image was
  // unrecoverable. It was reachable by ordinary use: the picker clamps to the
  // BROWSER-decoded duration while the route checks `durationSec` recorded at
  // upload, and those disagree by a frame or two on real videos.
  //
  // The older test above could not catch it — its video has no cover at all,
  // so there was nothing to destroy. The cover has to be PRESENT for the
  // destructive path to exist.
  it("keeps the uploaded cover when the requested frame is rejected", async () => {
    mockPrisma.video.findFirst.mockResolvedValue({
      id: "vid-1",
      coverImagePath: "covers/u1/vid-1.jpg",
      coverFrameMs: null,
      durationSec: 30,
    });

    const res = await POST(jsonReq({ frameMs: 30_001 }), ctx);

    expect(res.status).toBe(400);
    // The row is untouched...
    expect(mockPrisma.video.update).not.toHaveBeenCalled();
    // ...so the object it still references must survive.
    expect(mockStorage.deleteStorageObject).not.toHaveBeenCalled();
  });

  // The delete still has to HAPPEN on the paths that legitimately orphan the
  // object — otherwise "never delete" would be a passing but useless fix.
  it("drops the old cover only after the clear is committed", async () => {
    mockPrisma.video.findFirst.mockResolvedValue({
      id: "vid-1",
      coverImagePath: "covers/u1/vid-1.jpg",
      coverFrameMs: null,
      durationSec: 30,
    });
    const order: string[] = [];
    mockPrisma.video.update.mockImplementation(async () => {
      order.push("update");
      return { coverImagePath: null, coverFrameMs: null };
    });
    mockStorage.deleteStorageObject.mockImplementation(async () => {
      order.push("delete");
    });

    const res = await POST(jsonReq({ clear: true }), ctx);

    expect(res.status).toBe(200);
    expect(mockStorage.deleteStorageObject).toHaveBeenCalledWith(
      "covers/u1/vid-1.jpg",
    );
    // Commit first, delete second. Reversing these is the defect.
    expect(order).toEqual(["update", "delete"]);
  });

  it("refuses a non-image upload", async () => {
    const form = new FormData();
    form.append("cover", new Blob([new Uint8Array([1])], { type: "video/mp4" }), "x.mp4");
    const res = await POST(
      new NextRequest("https://app.example.com/api/videos/vid-1/cover", {
        method: "POST",
        body: form,
      }),
      ctx,
    );
    expect(res.status).toBe(415);
    expect(mockStorage.uploadBuffer).not.toHaveBeenCalled();
  });

  it("refuses a video the caller does not own", async () => {
    mockPrisma.video.findFirst.mockResolvedValue(null);
    const res = await POST(jsonReq({ frameMs: 100 }), ctx);
    expect(res.status).toBe(404);
    expect(mockPrisma.video.update).not.toHaveBeenCalled();
  });
});
