import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export type UncommittedDriveVideo = {
  id: string;
  userId: string;
  storagePath: string;
};

export type UncommittedDriveVideoCleanup = {
  rowDeleted: boolean;
  storageDeleted: boolean;
  rowError?: unknown;
  storageError?: unknown;
};

/**
 * Delete only this worker's uncommitted Drive Video, DB first.
 *
 * The parent row lock serializes against FK inserts. The following fresh read
 * rechecks owner/path/marker and every Video relation before delete; a real or
 * concurrently attached post therefore survives. Bytes are touched only after
 * that guarded transaction commits.
 */
export async function cleanupUncommittedDriveVideo(
  video: UncommittedDriveVideo,
  deleteStorageObject: (storagePath: string) => Promise<unknown>,
): Promise<UncommittedDriveVideoCleanup> {
  let rowDeleted: boolean;
  try {
    rowDeleted = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "Video"
        WHERE "id" = ${video.id}
          AND "userId" = ${video.userId}
          AND "storagePath" = ${video.storagePath}
        FOR UPDATE
      `);
      if (locked.length !== 1) return false;

      const unreferenced = await tx.video.findFirst({
        where: {
          id: video.id,
          userId: video.userId,
          storagePath: video.storagePath,
          driveFileId: null,
          scheduledPosts: { none: {} },
          deliveredForPosts: { none: {} },
          unifiedVideos: { none: {} },
        },
        select: { id: true },
      });
      if (!unreferenced) return false;

      const deleted = await tx.video.deleteMany({
        where: {
          id: video.id,
          userId: video.userId,
          storagePath: video.storagePath,
          driveFileId: null,
        },
      });
      return deleted.count === 1;
    }, { maxWait: 5_000, timeout: 10_000 });
  } catch (rowError) {
    return { rowDeleted: false, storageDeleted: false, rowError };
  }

  if (!rowDeleted) return { rowDeleted: false, storageDeleted: false };

  try {
    await deleteStorageObject(video.storagePath);
    return { rowDeleted: true, storageDeleted: true };
  } catch (storageError) {
    return { rowDeleted: true, storageDeleted: false, storageError };
  }
}
