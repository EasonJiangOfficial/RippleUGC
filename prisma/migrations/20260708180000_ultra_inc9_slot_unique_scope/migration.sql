-- ULTRA managed tier — Increment 9 follow-up: SCOPE the slot-unique index to
-- VA-grid-managed rows (.claude/plan/ultra-workflow-v2.md — prod incident: 68
-- duplicate occupying NORMAL planner/drive placeholder rows, 28 groups).
--
-- WHY: 20260708170000_ultra_inc9_slot_unique created a partial UNIQUE index on
-- (campaignId, scheduledAt) over OCCUPYING statuses that was GLOBAL across every
-- campaign — but only the ULTRA managed paths (createManagedUltraPost) catch its
-- P2002 and re-snap. Non-managed writers (ensure-daily-rows.createMany →
-- whole-tx rollback → /api/posts/ensure-daily 500, POST /api/posts non-managed
-- create, ultra script-drop, worker drive-fill) had no P2002 handling, so a
-- routine same-instant collision between NORMAL planner placeholders now aborts
-- them. This narrows the index predicate so ONLY vaGridManaged rows are
-- constrained, restoring the pre-index behavior for everyone else while keeping
-- the DB backstop for the VA-grid slot serialization.
--
-- The vaGridManaged discriminator column is added first (additive, NOT NULL
-- DEFAULT false). Because every EXISTING row is created UNFLAGGED (false), the
-- narrowed index starts EMPTY — so, unlike the original migration, there is NO
-- pre-deploy duplicate scan needed here: no existing row can violate a predicate
-- no existing row satisfies. Managed rows re-enter the index as they are created
-- / re-dispatched with vaGridManaged = true. The per-VA advisory lock
-- (acquireVaSlotLockForCreator) remains the PRIMARY serialization guard; this
-- index is defense-in-depth for the exact-instant residual case only.
--
-- Index NAME is preserved (ScheduledPost_campaignId_scheduledAt_active_key) so
-- isSlotConflictError's SLOT_UNIQUE_INDEX match (lib/ultra/snap-schedule.ts) and
-- the bounded re-snap retry keep working unchanged.

-- AlterTable: additive discriminator (backfills false on every existing row).
ALTER TABLE "ScheduledPost"
    ADD COLUMN "vaGridManaged" BOOLEAN NOT NULL DEFAULT false;

-- Replace the GLOBAL slot-unique index with one narrowed to managed rows.
DROP INDEX "ScheduledPost_campaignId_scheduledAt_active_key";

CREATE UNIQUE INDEX "ScheduledPost_campaignId_scheduledAt_active_key"
    ON "ScheduledPost"("campaignId", "scheduledAt")
    WHERE "campaignId" IS NOT NULL
      AND "vaGridManaged"
      AND "status" IN ('SCHEDULED', 'PENDING_APPROVAL', 'PUBLISHING');
