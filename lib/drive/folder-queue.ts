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

/** Re-evaluate topology only after the same User lock as consolidation/import.
 * A stale pre-I/O candidate scan can never claim a newly arrived sibling row. */
export async function claimDriveSlotInTx(tx: Prisma.TransactionClient, folder: Parameters<typeof lockDriveImportSettingsInTx>[1], claim: Prisma.ScheduledPostUpdateManyArgs) {
  await lockDriveImportSettingsInTx(tx, folder);
  const siblingCount = await tx.driveWatchFolder.count({ where: { campaignId: folder.campaignId, userId: folder.userId } });
  const scope = driveFolderQueueWhere(folder, siblingCount > 1);
  return tx.scheduledPost.updateMany({ ...claim, where: { AND: [claim.where ?? {}, scope] }, data: { ...claim.data, driveWatchFolderId: folder.id } });
}
