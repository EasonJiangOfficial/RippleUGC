-- ULTRA managed tier — Increment 9 follow-up: SCOPE the slot-unique invariant to
-- VA-grid-managed rows (.claude/plan/ultra-workflow-v2.md — prod incident: 68
-- duplicate occupying NORMAL planner/drive placeholder rows, 28 groups).
--
-- WHY: 20260708170000_ultra_inc9_slot_unique created a partial UNIQUE index on
-- (campaignId, scheduledAt) over OCCUPYING statuses that was GLOBAL across every
-- campaign — but only the ULTRA managed paths (createManagedUltraPost, and now
-- dispatch's atomic claim) catch its P2002 and re-snap. Non-managed writers
-- (ensure-daily-rows.createMany → whole-tx rollback → /api/posts/ensure-daily
-- 500, POST /api/posts non-managed create, ultra script-drop, worker drive-fill)
-- had no P2002 handling, so a routine same-instant collision between NORMAL
-- planner placeholders now aborts them. This re-scopes the invariant so ONLY
-- vaGridManaged rows are constrained, restoring the pre-index behavior for
-- everyone else while keeping the DB backstop for the VA-grid slot serialization.
--
-- SHAPE (per review gate ruling): create the NARROWED index under a NEW name
-- FIRST, then drop the old GLOBAL one — so the unique invariant is never absent
-- for even one statement. The new index carries a NEW discriminator predicate
-- (`vaGridManaged IS TRUE`), so it is a genuinely different constraint and must
-- have its own name; the matcher (lib/ultra/snap-schedule.isSlotConflictError)
-- is repointed to this new name in the same release. The already-deployed Inc-9
-- migration is NOT edited.
--
-- The vaGridManaged discriminator column is added first (additive, NOT NULL
-- DEFAULT false). Because every EXISTING row is created UNFLAGGED (false), the
-- narrowed index starts EMPTY — so, unlike the original migration, there is NO
-- pre-deploy duplicate scan needed here: no existing row can violate a predicate
-- no existing row satisfies. Existing managed rows stay UNFLAGGED; they acquire
-- the flag only as they are re-created / re-dispatched with vaGridManaged = true.
-- The per-VA advisory lock (acquireVaSlotLockForCreator) + the schedule-context
-- occupancy read remain the PRIMARY serialization guard; this index is
-- defense-in-depth for the exact-instant residual case only.

-- AlterTable: additive discriminator (backfills false on every existing row).
ALTER TABLE "ScheduledPost"
    ADD COLUMN "vaGridManaged" BOOLEAN NOT NULL DEFAULT false;

-- Create the NARROWED slot-unique index (new name) BEFORE dropping the old one,
-- so the invariant is continuously covered. Starts empty (all rows default
-- false) → no pre-deploy duplicate scan.
CREATE UNIQUE INDEX "ScheduledPost_campaignId_scheduledAt_vaGrid_active_key"
    ON "ScheduledPost"("campaignId", "scheduledAt")
    WHERE "vaGridManaged" IS TRUE
      AND "campaignId" IS NOT NULL
      AND "status" IN ('SCHEDULED', 'PENDING_APPROVAL', 'PUBLISHING');

-- Drop the old GLOBAL index now that its narrowed replacement is live.
DROP INDEX "ScheduledPost_campaignId_scheduledAt_active_key";
