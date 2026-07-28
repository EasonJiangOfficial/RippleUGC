/**
 * lib/drive/recover-targetless-shells.ts — #42 recovery for Drive-imported
 * ScheduledPosts that landed with a Video but zero PostTargets.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  findManyPosts: vi.fn(),
  findFirstFolder: vi.fn(),
  findManyAccounts: vi.fn(),
  $transaction: vi.fn(),
  videoDelete: vi.fn(),
  deleteStorageObject: vi.fn(),
  reEnqueue: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findMany: (...a: unknown[]) => h.findManyPosts(...a) },
    driveWatchFolder: { findFirst: (...a: unknown[]) => h.findFirstFolder(...a) },
    connectedAccount: { findMany: (...a: unknown[]) => h.findManyAccounts(...a) },
    video: { delete: (...a: unknown[]) => h.videoDelete(...a) },
    $transaction: (...a: unknown[]) => h.$transaction(...a),
  },
}));
vi.mock("@/lib/storage", () => ({
  deleteStorageObject: (...a: unknown[]) => h.deleteStorageObject(...a),
}));
vi.mock("@/lib/posts/recover-scheduled", () => ({
  reEnqueueScheduledPublish: (...a: unknown[]) => h.reEnqueue(...a),
}));

import {
  recoverDriveTargetlessShells,
  TARGETLESS_GRACE_MS,
} from "@/lib/drive/recover-targetless-shells";

const NOW = Date.UTC(2026, 6, 27, 12, 0, 0);

function orphan(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    userId: "user-1",
    campaignId: "camp-1",
    status: "SCHEDULED",
    scheduledAt: new Date(NOW + 60_000),
    publishJobId: null,
    description: "My Clip",
    videoId: "vid-1",
    video: {
      id: "vid-1",
      storagePath: "videos/user-1/clip.mp4",
      filename: "My Clip.mp4",
      driveFileId: "drive-file-1",
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.deleteStorageObject.mockResolvedValue(undefined);
  h.videoDelete.mockResolvedValue({ id: "vid-1" });
  h.reEnqueue.mockResolvedValue(true);
  h.findManyAccounts.mockResolvedValue([
    { id: "acc-ig", platform: "INSTAGRAM", username: "creator" },
  ]);
  h.findFirstFolder.mockResolvedValue({
    id: "folder-1",
    postToAccountIds: ["acc-ig"],
    youtubePrivacy: null,
    youtubeCategoryId: null,
    youtubeMadeForKids: null,
    tiktokPrivacyLevel: null,
    tiktokAllowComment: true,
    tiktokAllowDuet: true,
    tiktokAllowStitch: true,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    igTrialReelType: null,
  });
});

describe("recoverDriveTargetlessShells", () => {
  it("restores targets from the watch folder and re-enqueues a SCHEDULED post", async () => {
    h.findManyPosts.mockResolvedValue([orphan()]);
    h.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<number>) => {
      const tx = {
        scheduledPost: {
          findFirst: vi.fn().mockResolvedValue({ id: "post-1" }),
        },
        postTarget: {
          createMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
      };
      return fn(tx);
    });

    const result = await recoverDriveTargetlessShells(NOW);

    expect(result).toEqual({
      scanned: 1,
      targetsRestored: 1,
      clearedForRetry: 0,
      restoredIds: ["post-1"],
      clearedIds: [],
    });
    expect(h.reEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: "post-1",
        expectedPublishJobId: null,
        reason: "drive target-less shell recovery",
      }),
    );
    expect(h.videoDelete).not.toHaveBeenCalled();

    // Query must apply the grace floor so we never race an in-flight create.
    const where = h.findManyPosts.mock.calls[0][0].where;
    expect(where.createdAt.lte.getTime()).toBe(NOW - TARGETLESS_GRACE_MS);
    expect(where.video).toEqual({ driveFileId: { not: null } });
    expect(where.targets).toEqual({ none: {} });
  });

  it("clears the import marker when no publishable targets can be built", async () => {
    h.findManyPosts.mockResolvedValue([orphan()]);
    // YouTube-only folder with no defaults → seed builder skips everything.
    h.findManyAccounts.mockResolvedValue([
      { id: "acc-yt", platform: "YOUTUBE", username: "yt" },
    ]);
    h.findFirstFolder.mockResolvedValue({
      id: "folder-1",
      postToAccountIds: ["acc-yt"],
      youtubePrivacy: null,
      youtubeCategoryId: null,
      youtubeMadeForKids: null,
      tiktokPrivacyLevel: null,
      tiktokAllowComment: true,
      tiktokAllowDuet: true,
      tiktokAllowStitch: true,
      tiktokIsBrandOrganic: false,
      tiktokIsBrandedContent: false,
      igTrialReelType: null,
    });

    const result = await recoverDriveTargetlessShells(NOW);

    expect(result.clearedForRetry).toBe(1);
    expect(result.targetsRestored).toBe(0);
    expect(h.deleteStorageObject).toHaveBeenCalledWith("videos/user-1/clip.mp4");
    expect(h.videoDelete).toHaveBeenCalledWith({ where: { id: "vid-1" } });
    expect(h.reEnqueue).not.toHaveBeenCalled();
  });

  it("does not re-enqueue PENDING_APPROVAL after restoring targets", async () => {
    h.findManyPosts.mockResolvedValue([
      orphan({ status: "PENDING_APPROVAL" }),
    ]);
    h.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<number>) => {
      const tx = {
        scheduledPost: {
          findFirst: vi.fn().mockResolvedValue({ id: "post-1" }),
        },
        postTarget: {
          createMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
      };
      return fn(tx);
    });

    const result = await recoverDriveTargetlessShells(NOW);
    expect(result.targetsRestored).toBe(1);
    expect(h.reEnqueue).not.toHaveBeenCalled();
  });

  it("no-ops when there are no orphans", async () => {
    h.findManyPosts.mockResolvedValue([]);
    const result = await recoverDriveTargetlessShells(NOW);
    expect(result).toEqual({
      scanned: 0,
      targetsRestored: 0,
      clearedForRetry: 0,
      restoredIds: [],
      clearedIds: [],
    });
  });
});
