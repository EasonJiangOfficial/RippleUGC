import { afterAll, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";

vi.mock("@/lib/prisma", async () => ({
  prisma: (await import("./db")).makeTestPrisma(),
}));

import { prisma as cleanupDb } from "@/lib/prisma";
import { cleanupUncommittedDriveVideo } from "@/lib/drive/credit-refusal-cleanup";

const writerDb = makeTestPrisma();
const observerDb = makeTestPrisma();
const prefix = `drive-cleanup-race-${process.pid}-${Date.now()}`;
const userId = `${prefix}-user`;
const videoId = `${prefix}-video`;
const postId = `${prefix}-post`;
const storagePath = `videos/${userId}/${videoId}.mp4`;

afterAll(async () => {
  await observerDb.scheduledPost.deleteMany({ where: { id: postId } });
  await observerDb.video.deleteMany({ where: { id: videoId } });
  await observerDb.user.deleteMany({ where: { id: userId } });
  await Promise.all([
    cleanupDb.$disconnect(),
    writerDb.$disconnect(),
    observerDb.$disconnect(),
  ]);
});

it("does not cascade a reference committed while cleanup waits for the Video row lock", async () => {
  await observerDb.user.create({
    data: { id: userId, email: `${userId}@ripple.test`, role: "CREATOR" },
  });
  await observerDb.video.create({
    data: {
      id: videoId,
      userId,
      filename: "drive-race.mp4",
      storagePath,
      sizeBytes: BigInt(1),
      mimeType: "video/mp4",
      driveFileId: null,
    },
  });

  let releaseWriter!: () => void;
  const writerRelease = new Promise<void>((resolve) => {
    releaseWriter = resolve;
  });
  let referenceInserted!: () => void;
  const inserted = new Promise<void>((resolve) => {
    referenceInserted = resolve;
  });
  let writerPid = 0;

  const writer = writerDb.$transaction(
    async (tx) => {
      const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      writerPid = backend.pid;
      await tx.scheduledPost.create({
        data: {
          id: postId,
          userId,
          videoId,
          description: "Concurrent retained post",
          scheduledAt: new Date("2026-09-14T12:00:00Z"),
        },
      });
      referenceInserted();
      await writerRelease;
    },
    { maxWait: 5_000, timeout: 10_000 },
  );
  await inserted;

  const deleteStorageObject = vi.fn(async () => undefined);
  const cleanup = cleanupUncommittedDriveVideo(
    { id: videoId, userId, storagePath },
    deleteStorageObject,
  );

  const deadline = Date.now() + 3_000;
  let cleanupWaitedForLock = false;
  try {
    while (Date.now() < deadline && !cleanupWaitedForLock) {
      const waits = await observerDb.$queryRaw<Array<{ waiting: boolean }>>`
        SELECT TRUE AS waiting
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND usename = current_user
          AND wait_event_type = 'Lock'
          AND query ILIKE '%FOR UPDATE%'
          AND ${writerPid} = ANY(pg_blocking_pids(pid))
        LIMIT 1
      `;
      cleanupWaitedForLock = waits.length === 1;
      if (!cleanupWaitedForLock) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
  } finally {
    releaseWriter();
    await writer;
  }

  expect(await cleanup).toEqual({ rowDeleted: false, storageDeleted: false });
  expect(cleanupWaitedForLock).toBe(true);
  expect(deleteStorageObject).not.toHaveBeenCalled();
  expect(await observerDb.video.count({ where: { id: videoId } })).toBe(1);
  expect(
    await observerDb.scheduledPost.count({ where: { id: postId, videoId } }),
  ).toBe(1);
});
