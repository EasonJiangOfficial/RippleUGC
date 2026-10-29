import type { Prisma } from "@prisma/client";
import { lockDriveImportSettingsInTx } from "@/lib/swello/drive-settings";

/** Keep a folder's schedule and targetless queue separate from sibling folders.
 * Legacy single-folder deals retain their campaign-wide scheduling behavior. */
export function driveFolderQueueWhere(folder: { id: string; postToAccountIds: string[] }, multipleFolders: boolean): Prisma.ScheduledPostWhereInput {
  return { OR: [
    { driveWatchFolderId: folder.id },
    ...(!multipleFolders ? [{ driveWatchFolderId: null, targets: { none: {} } }] : []),
    { driveWatchFolderId: null, targets: { some: { connectedAccountId: { in: folder.postToAccountIds } }, every: { connectedAccountId: { in: folder.postToAccountIds } } } },
  ] };
}

/** Delete one folder and release its unfilled rows to NULL, in the import /
 * daily-row lock order (User -> Campaign -> Folder). The row's folder id is a bare
 * column with no FK: left behind, no queue ever claims that id again. A sole
 * surviving or replacement folder claims the released targetless rows. On a deal
 * that keeps 2+ folders, ensureDailyRows deals the released untouched shells out
 * again; a row the creator wrote on (a caption, or a phase past NOT_STARTED) stays
 * NULL, and no multi-folder queue claims it (as before this change). */
export async function deleteWatchFolderInTx(tx: Prisma.TransactionClient, folder: { id: string; userId: string; campaignId: string }) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${folder.userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${folder.campaignId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "DriveWatchFolder" WHERE id=${folder.id} FOR UPDATE`;
  await tx.scheduledPost.updateMany({
    where: { userId: folder.userId, campaignId: folder.campaignId, driveWatchFolderId: folder.id, videoId: null, status: "SCHEDULED" },
    data: { driveWatchFolderId: null },
  });
  return tx.driveWatchFolder.delete({ where: { id: folder.id, campaignId: folder.campaignId } });
}

/** Re-evaluate topology only after the same User lock as consolidation/import.
 * A stale pre-I/O candidate scan can never claim a newly arrived sibling row. */
export async function claimDriveSlotInTx(tx: Prisma.TransactionClient, folder: Parameters<typeof lockDriveImportSettingsInTx>[1], claim: Prisma.ScheduledPostUpdateManyArgs) {
  await lockDriveImportSettingsInTx(tx, folder);
  const siblingCount = await tx.driveWatchFolder.count({ where: { campaignId: folder.campaignId, userId: folder.userId } });
  const scope = driveFolderQueueWhere(folder, siblingCount > 1);
  return tx.scheduledPost.updateMany({ ...claim, where: { AND: [claim.where ?? {}, scope] }, data: { ...claim.data, driveWatchFolderId: folder.id } });
}
