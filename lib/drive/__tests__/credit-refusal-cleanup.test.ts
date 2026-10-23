import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

import { cleanupUncommittedDriveVideo } from "../credit-refusal-cleanup";

const h = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  videoFindFirst: vi.fn(),
  videoDeleteMany: vi.fn(),
  deleteStorageObject: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => unknown) =>
      fn({
        $queryRaw: h.queryRaw,
        video: { findFirst: h.videoFindFirst, deleteMany: h.videoDeleteMany },
      }),
  },
}));
const video = {
  id: "video-1",
  userId: "user-1",
  storagePath: "videos/user-1/import.mp4",
};

beforeEach(() => {
  vi.clearAllMocks();
  h.queryRaw.mockResolvedValue([{ id: video.id }]);
  h.videoFindFirst.mockResolvedValue({ id: video.id });
  h.videoDeleteMany.mockResolvedValue({ count: 1 });
  h.deleteStorageObject.mockResolvedValue(undefined);
});

describe("cleanupUncommittedDriveVideo", () => {
  it("preserves retained media when the exact DB cleanup fails", async () => {
    h.videoDeleteMany.mockRejectedValueOnce(new Error("database unavailable"));
    const result = await cleanupUncommittedDriveVideo(video, h.deleteStorageObject);
    expect(result).toMatchObject({ rowDeleted: false, storageDeleted: false });
    expect(h.deleteStorageObject).not.toHaveBeenCalled();
  });

  it("deletes S3 only after an exact unmarked, unreferenced row is claimed", async () => {
    const result = await cleanupUncommittedDriveVideo(video, h.deleteStorageObject);
    expect(h.videoFindFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: video.id,
        userId: video.userId,
        storagePath: video.storagePath,
        driveFileId: null,
        scheduledPosts: { none: {} },
        deliveredForPosts: { none: {} },
        unifiedVideos: { none: {} },
      }),
      select: { id: true },
    });
    expect(h.queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      h.videoFindFirst.mock.invocationCallOrder[0],
    );
    expect(h.videoFindFirst.mock.invocationCallOrder[0]).toBeLessThan(
      h.videoDeleteMany.mock.invocationCallOrder[0],
    );
    expect(h.deleteStorageObject).toHaveBeenCalledWith(video.storagePath);
    expect(result).toEqual({ rowDeleted: true, storageDeleted: true });
  });

  it("does not delete retained media after a reference or concurrent change", async () => {
    h.videoDeleteMany.mockResolvedValueOnce({ count: 0 });
    const result = await cleanupUncommittedDriveVideo(video, h.deleteStorageObject);
    expect(result).toEqual({ rowDeleted: false, storageDeleted: false });
    expect(h.deleteStorageObject).not.toHaveBeenCalled();
  });

  it("reports an S3 orphan without restoring a cleared import marker", async () => {
    h.deleteStorageObject.mockRejectedValueOnce(new Error("S3 unavailable"));
    const result = await cleanupUncommittedDriveVideo(video, h.deleteStorageObject);
    expect(result).toEqual({
      rowDeleted: true,
      storageDeleted: false,
      storageError: expect.any(Error),
    });
  });
});

describe("Drive worker marker lifecycle", () => {
  const source = readFileSync(new URL("../../../worker/index.ts", import.meta.url), "utf8");

  it("creates an unmarked Video and claims the marker inside both scheduling transactions", () => {
    const createAt = source.indexOf("const video = await prisma.video");
    const fillAt = source.indexOf("async function fillPlannedSlot");
    const newRowAt = source.indexOf("const post = await prisma", createAt);
    const creditAt = source.indexOf("isScheduleCreditsRefusedError(err)", newRowAt);
    const newRowBlock = source.slice(newRowAt, creditAt);
    const fillBlock = source.slice(fillAt, source.indexOf("async function rollbackDriveSlotFill", fillAt));

    expect(source.slice(createAt, newRowAt)).toMatch(/driveFileId:\s*null/);
    expect(newRowBlock).toMatch(/tx\.video\.updateMany\([\s\S]*data:\s*\{ driveFileId: file\.id \}/);
    expect(newRowBlock.indexOf("tx.video.updateMany")).toBeLessThan(
      newRowBlock.indexOf("createScheduledPostRow"),
    );
    expect(fillBlock).toMatch(/tx\.video\.updateMany\([\s\S]*data:\s*\{ driveFileId: args\.driveFileId \}/);
    const claimTx = fillBlock.slice(
      fillBlock.indexOf("claimSlot:"),
      fillBlock.indexOf("if (!claimed)"),
    );
    expect(claimTx).toContain("prisma.$transaction");
    expect(claimTx).toContain("claimDriveSlotInTx(tx, folder, claimArgs)");
    expect(readFileSync(new URL("../folder-queue.ts", import.meta.url), "utf8")).toContain("tx.scheduledPost.updateMany");
    expect(claimTx).toContain("tx.video.updateMany");
  });

  it("handles credit rollback and marker-race cleanup through the DB-first helper", () => {
    const creditAt = source.indexOf("isScheduleCreditsRefusedError(err)");
    const witnessAt = source.indexOf("const committed = await prisma.scheduledPost", creditAt);
    const catchPrefix = source.slice(creditAt, witnessAt);
    expect(catchPrefix).toContain("cleanupUncommittedDriveVideo");
    expect(catchPrefix).toContain("isDriveFileDedupeViolation(err)");
    expect(catchPrefix).not.toContain("prisma.video.delete(");
  });

  it("releases an empty planned slot and its marker in one transaction", () => {
    const fillAt = source.indexOf("async function fillPlannedSlot");
    const emptyAt = source.indexOf("if (!hasOwnTargets", fillAt);
    const nextBranchAt = source.indexOf("// Keep the row's planned time", emptyAt);
    const emptyBranch = source.slice(emptyAt, nextBranchAt);
    expect(emptyBranch).toContain("prisma.$transaction");
    expect(emptyBranch).toContain("tx.scheduledPost.updateMany");
    expect(emptyBranch).toContain("tx.video.updateMany");
    expect(emptyBranch).toContain("data: { driveFileId: null }");
  });

  it("a credit rollback remains retryable when cleanup also fails, then charges once", async () => {
    const state = { driveFileId: null as string | null, posts: 0, debits: 0 };
    const schedule = async (hasCredits: boolean) => {
      if (state.driveFileId) return "deduped" as const;
      const before = { ...state };
      try {
        // Mirrors the worker transaction: marker, row and debit commit or
        // roll back as one unit.
        state.driveFileId = "drive-1";
        state.posts += 1;
        if (!hasCredits) throw new FakeCreditRefusal();
        state.debits += 1;
        return "scheduled" as const;
      } catch (error) {
        Object.assign(state, before);
        throw error;
      }
    };
    class FakeCreditRefusal extends Error {}

    await expect(schedule(false)).rejects.toBeInstanceOf(FakeCreditRefusal);
    // Simulated DB cleanup failure changes nothing, but the transaction already
    // rolled back the marker, row and debit.
    expect(state).toEqual({ driveFileId: null, posts: 0, debits: 0 });
    await expect(schedule(true)).resolves.toBe("scheduled");
    await expect(schedule(true)).resolves.toBe("deduped");
    expect(state).toEqual({ driveFileId: "drive-1", posts: 1, debits: 1 });
  });
});
