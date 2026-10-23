/** Phase 1 keeps the legacy unique index until every old Prisma client drains.
 * Use its atomic refusal rather than a racy count or a process-local flag. */
export const DRIVE_FOLDER_ROLLOUT_MESSAGE = "Another Drive folder can be added after the account-set rollout finishes. Your existing folder is unchanged.";
export function isDriveFolderRolloutRefusal(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { code?: string; meta?: { target?: unknown } };
  return value.code === "P2002" && Array.isArray(value.meta?.target) &&
    value.meta.target.length === 1 && value.meta.target[0] === "campaignId";
}
