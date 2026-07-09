-- ULTRA managed tier — Increment 9: per-VA slot serialization backstop
-- (.claude/plan/ultra-workflow-v2.md — concurrent-create/dispatch race fix).
--
-- ADDITIVE ONLY: one partial UNIQUE index on the existing, already-RLS-covered
-- ScheduledPost table. No DROP, no RENAME, no column/NOT-NULL change, no data
-- write. Generated DB-free via `prisma migrate diff`: a PARTIAL unique index is
-- not expressible in the Prisma schema, so the introspected datamodel is
-- unchanged → zero drift. Safe to `migrate deploy` on prod.
--
-- Why: slot selection for a VA-grid-managed post is a non-atomic
-- read → pick → write. The PRIMARY guard is a per-VA transaction-scoped advisory
-- lock (lib/ultra/schedule-context.acquireVaSlotLockForCreator) that serializes
-- concurrent creates/dispatches so the 2nd waiter re-snaps around the 1st's
-- now-committed row instead of picking the SAME slot. This index is
-- DEFENSE-IN-DEPTH: it blocks the most damaging residual case at the DB — two
-- OCCUPYING rows on the same campaign at the EXACT same instant (a same-anchor
-- snap the lock somehow missed). A P2002 here triggers a bounded re-snap retry
-- (lib/ultra/snap-schedule.createManagedUltraPost).
--
-- Only OCCUPYING statuses are constrained (SCHEDULED / PENDING_APPROVAL /
-- PUBLISHING) — CANCELLED / FAILED / REJECTED / PUBLISHED / PARTIALLY_PUBLISHED
-- rows may freely share an instant (e.g. a re-scheduled repost after a cancel).
-- Postgres treats NULLs as distinct AND the predicate excludes them, so
-- campaignId-less (own/draft) rows are entirely unaffected.
--
-- PRE-DEPLOY CHECK: CREATE UNIQUE INDEX fails if prod already holds duplicate
-- (campaignId, scheduledAt) pairs among occupying rows — scan + resolve first:
--   SELECT "campaignId", "scheduledAt", COUNT(*) FROM "ScheduledPost"
--   WHERE "campaignId" IS NOT NULL
--     AND "status" IN ('SCHEDULED', 'PENDING_APPROVAL', 'PUBLISHING')
--   GROUP BY 1, 2 HAVING COUNT(*) > 1;

-- CreateIndex
CREATE UNIQUE INDEX "ScheduledPost_campaignId_scheduledAt_active_key"
    ON "ScheduledPost"("campaignId", "scheduledAt")
    WHERE "campaignId" IS NOT NULL
      AND "status" IN ('SCHEDULED', 'PENDING_APPROVAL', 'PUBLISHING');
