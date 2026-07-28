/**
 * lib/drive/recover-stranded-imports.ts — clear Drive Videos that have a
 * driveFileId marker but never got a ScheduledPost, so the next poll retries.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  findManyVideos: vi.fn(),
  videoDelete: vi.fn(),
  deleteStorageObject: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    video: {
      findMany: (...a: unknown[]) => h.findManyVideos(...a),
      delete: (...a: unknown[]) => h.videoDelete(...a),
    },
  },
}));
vi.mock("@/lib/storage", () => ({
  deleteStorageObject: (...a: unknown[]) => h.deleteStorageObject(...a),
}));

import {
  recoverDriveStrandedImports,
  STRANDED_GRACE_MS,
} from "@/lib/drive/recover-stranded-imports";

const NOW = Date.UTC(2026, 6, 27, 12, 0, 0);

function stranded(overrides: Record<string, unknown> = {}) {
  return {
    id: "vid-1",
    storagePath: "videos/user-1/clip.mp4",
    filename: "clip.mp4",
    driveFileId: "drive-file-1",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.deleteStorageObject.mockResolvedValue(undefined);
  h.videoDelete.mockResolvedValue({ id: "vid-1" });
});

describe("recoverDriveStrandedImports", () => {
  it("deletes storage then the Video so the driveFileId marker is freed", async () => {
    h.findManyVideos.mockResolvedValue([stranded()]);

    const result = await recoverDriveStrandedImports(NOW);

    expect(h.findManyVideos).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          driveFileId: { not: null },
          scheduledPosts: { none: {} },
          createdAt: { lte: new Date(NOW - STRANDED_GRACE_MS) },
          user: { plan: { not: "ULTRA" } },
        }),
      }),
    );
    expect(h.deleteStorageObject).toHaveBeenCalledWith("videos/user-1/clip.mp4");
    expect(h.videoDelete).toHaveBeenCalledWith({ where: { id: "vid-1" } });
    expect(h.deleteStorageObject.mock.invocationCallOrder[0]).toBeLessThan(
      h.videoDelete.mock.invocationCallOrder[0],
    );
    expect(result).toEqual({
      scanned: 1,
      clearedForRetry: 1,
      clearedIds: ["vid-1"],
    });
  });

  it("queries only non-Ultra users so READY holds are never cleared", async () => {
    h.findManyVideos.mockResolvedValue([]);

    await recoverDriveStrandedImports(NOW);

    expect(h.findManyVideos.mock.calls[0][0].where.user).toEqual({
      plan: { not: "ULTRA" },
    });
  });

  it("keeps going when storage delete fails (still clears the marker)", async () => {
    h.findManyVideos.mockResolvedValue([stranded()]);
    h.deleteStorageObject.mockRejectedValueOnce(new Error("s3 500"));

    const result = await recoverDriveStrandedImports(NOW);

    expect(h.videoDelete).toHaveBeenCalledTimes(1);
    expect(result.clearedForRetry).toBe(1);
  });

  it("does not count a Video whose delete fails", async () => {
    h.findManyVideos.mockResolvedValue([stranded()]);
    h.videoDelete.mockRejectedValueOnce(new Error("fk race"));

    const result = await recoverDriveStrandedImports(NOW);

    expect(result.clearedForRetry).toBe(0);
    expect(result.clearedIds).toEqual([]);
  });
});
