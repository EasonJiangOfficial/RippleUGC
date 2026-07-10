/**
 * Fail-closed drive-folder remediation for a user leaving the ULTRA tier.
 *
 * THE HOLE THIS CLOSES
 * ────────────────────
 * `resolveDriveImport` (lib/drive/va-working-hours.ts) imports from the bare
 * `folderId` ONLY when a row knows nothing about a RAW inbox — i.e. when BOTH
 * `rawFolderId` AND `readyFolderId` are null. That final fallback exists so an
 * ordinary never-ULTRA single-folder user keeps importing from `folderId`.
 *
 * But a creator provisioned on ULTRA BEFORE the two-folder columns existed can
 * ALSO be in the both-null shape while `folderId` still points at the ULTRA RAW
 * inbox (the creator's unedited-footage folder). The moment an admin (or any
 * other transition) flips `User.plan` off ULTRA, `isUltra` goes false and the
 * worker would auto-import — and PUBLISH — that unedited footage, with the
 * ULTRA VA-approval hold gone too (worker/index.ts: the PENDING_APPROVAL hold
 * lives inside `if (isUltra)`; a non-ULTRA non-brand campaign creates SCHEDULED
 * rows that auto-publish).
 *
 * THE REMEDIATION
 * ───────────────
 * In the SAME transaction as the plan write, for every ACTIVE drive-watch row
 * of the downgraded user whose `rawFolderId` AND `readyFolderId` are both null,
 * copy `folderId` into `rawFolderId`. That flips the row into the resolver's
 * `rawFolderId !== null` branch, where a null `readyFolderId` yields
 * `skip("no-ready-folder")` — imports PAUSE (fail-closed, with the
 * DRIVE_READY_FOLDER_MISSING alert) until a READY folder distinct from the raw
 * inbox is configured. A folder that WAS safe is now merely paused, never
 * published; a folder that pointed at raw footage can never publish it.
 *
 * WHAT IT MUST NEVER DO
 * ─────────────────────
 *  - Touch a row whose `rawFolderId` is already set (the where-clause excludes
 *    it) — a properly-configured two-folder creator keeps importing from READY.
 *  - Touch a never-ULTRA single-folder user: this helper only runs on an
 *    ULTRA → non-ULTRA transition, so a plain user never reaches it.
 *  - Touch inactive rows. The worker polls `isActive: true` folders only, so an
 *    inactive OAuth-stub row (folderId "", isActive false, both columns null)
 *    is not a raw-footage risk; backfilling it would only spuriously pause a
 *    future legitimate single-folder setup on that campaign.
 *
 * Idempotent: a second downgrade finds `rawFolderId` already set → matches
 * nothing → no-op. Safe on a user with zero drive-watch rows → no-op.
 */
/**
 * The exact slice of an interactive-transaction client this helper touches. A
 * real `Prisma.TransactionClient` satisfies it structurally (so the call sites
 * pass `tx` unchanged), while keeping the contract narrow enough to fake in a
 * unit test WITHOUT an `as unknown as` cast.
 */
export interface DriveFolderBackfillTx {
  driveWatchFolder: {
    findMany(args: {
      where: {
        userId: string;
        isActive: boolean;
        rawFolderId: null;
        readyFolderId: null;
      };
      select: { id: true; folderId: true };
    }): Promise<Array<{ id: string; folderId: string }>>;
    update(args: {
      where: { id: string };
      data: { rawFolderId: string };
    }): Promise<unknown>;
  };
}

/**
 * Backfill `rawFolderId = folderId` on the downgraded user's legacy both-null
 * ACTIVE drive-watch folders. MUST be called inside the same transaction as the
 * `User.plan` write so the plan flip and the folder remediation are atomic.
 *
 * @param tx     an interactive-transaction client (`prisma.$transaction(async (tx) => …)`)
 * @param userId the id of the user being transitioned out of ULTRA
 * @returns the number of folders backfilled (0 = no-op)
 */
export async function demoteUltraDriveFolders(
  tx: DriveFolderBackfillTx,
  userId: string,
): Promise<number> {
  // Prisma's updateMany cannot copy one column into another in a single write,
  // so read the matching rows and copy per-row. The where-clause is the whole
  // safety contract: only THIS user, only ACTIVE rows, only where BOTH raw and
  // ready ids are null (so a populated rawFolderId is never clobbered).
  const rows = await tx.driveWatchFolder.findMany({
    where: {
      userId,
      isActive: true,
      rawFolderId: null,
      readyFolderId: null,
    },
    select: { id: true, folderId: true },
  });

  let backfilled = 0;
  for (const row of rows) {
    // A stub row that never had a real folder picked (folderId "") is not
    // importable and carries no raw-footage risk; setting rawFolderId "" would
    // only pause a future legitimate single-folder setup on this campaign.
    if (row.folderId === "") continue;
    await tx.driveWatchFolder.update({
      where: { id: row.id },
      data: { rawFolderId: row.folderId },
    });
    backfilled += 1;
  }
  return backfilled;
}
