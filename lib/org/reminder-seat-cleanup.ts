/**
 * lib/org/reminder-seat-cleanup.ts — manager-departure cleanup for per-creator
 * reminders (CreatorReminder).
 *
 * A reminder is shown to EXACTLY ONE person: the manager who wrote it (see
 * lib/org/creator-reminders.ts). Its audience is therefore a `createdByUserId`,
 * not the org — and `BrandTeamMember` is not an FK parent of the table, so
 * nothing in the database notices when that manager loses their SEAT rather than
 * their account.
 *
 * Without this, a manager removed from the team (or moved to a role without org
 * authority) leaves private notes about named students that:
 *   - they can no longer reach, because `requireOrgSession` stops resolving that
 *     org for them, and
 *   - nobody else can ever reach, because reminders are private by design,
 * i.e. undeletable invisible rows retaining personal remarks about real people
 * indefinitely. That is both a dead-data problem and a data-retention one.
 *
 * This is deliberately the SAME shape as `detachEditorFromOrg`
 * (lib/editor/task-detach.ts), which exists in the same two call sites for the
 * identical failure mode — rows left "invisible to the pool, nudged at a user who
 * has left". It runs INSIDE the caller's transaction so the seat change and the
 * cleanup commit atomically.
 *
 * SCOPE: exactly (this user) × (this org). A manager who also holds a seat at
 * ANOTHER org keeps every reminder they wrote there — the delete is joined
 * through `membership.brandId`, never applied to the user globally.
 *
 * NOT run for the creator side of the relationship: a creator leaving the roster
 * is already handled by the database (removeCreatorFromOrg deletes the
 * BrandMembership row and CreatorReminder cascades with it).
 */
import type { Prisma } from "@prisma/client";

/** The transaction-client surface this helper needs. */
export type ReminderCleanupTx = Pick<Prisma.TransactionClient, "creatorReminder">;

/**
 * Delete every reminder `userId` authored about members of org `orgId`.
 * Idempotent: a user with none is a no-op returning 0. Returns the row count so
 * callers can log/assert it.
 */
export async function deleteOrgRemindersForUser(
  tx: ReminderCleanupTx,
  userId: string,
  orgId: string,
): Promise<number> {
  const { count } = await tx.creatorReminder.deleteMany({
    where: {
      createdByUserId: userId,
      // Joined through the membership — NEVER a bare `createdByUserId` delete,
      // which would wipe the user's reminders at every other org they work with.
      membership: { brandId: orgId },
    },
  });
  return count;
}
