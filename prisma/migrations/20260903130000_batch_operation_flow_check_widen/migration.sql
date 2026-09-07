-- ═══════════════════════════════════════════════════════════════════════════
-- REPAIR: widen "BatchOperation_flow_check" on production, where the widening
-- that was already written CANNOT run.
--
-- ═══ WHY THE EXISTING WIDENING DOES NOTHING ═══════════════════════════════
-- Production applied main's 20260822120000_batch_operation, which created
--
--   CHECK ("flow" IN ('batch-plan', 'batch-handoff'))
--
-- On 2026-08-26 that file was EDITED on this branch to name four values instead.
-- `prisma migrate deploy` does no checksum validation and never re-runs an
-- applied migration, so on production that edit is dead text: the two-value CHECK
-- stays exactly as it is.
--
-- Meanwhile the still-PENDING 20260814120000 adds a SECOND check on the same
-- column, "BatchOperation_flow_allowed", naming all four values. Two CHECK
-- constraints on one column INTERSECT — they do not replace one another — so
-- after the V2 deploy production accepts:
--
--   {batch-plan, batch-handoff} ∩ {batch-plan, batch-post, batch-handoff,
--                                  draft-create}  =  {batch-plan, batch-handoff}
--
-- while `BatchFlow` in lib/idempotency/batch-operations.ts is
-- "batch-post" | "batch-plan" | "draft-create". Every POST /api/posts batch
-- create writes 'batch-post' and every POST /api/posts/draft carrying a
-- clientRef writes 'draft-create', so both raise 23514 — inside the SAME
-- transaction as the ScheduledPost rows, which makes the whole create 500.
--
-- Editing the applied file again would change nothing on production. The ONLY
-- statement that can move an applied constraint is a new, unapplied one, and
-- this is it.
--
-- ═══ ORDERING ═════════════════════════════════════════════════════════════
-- It sorts LAST on purpose: both constraints must already exist before it can
-- reconcile them. On a FRESH database the earlier files have by then created the
-- four-value pair, so DROP + re-add with the same four values is a no-op there —
-- which the replay test asserts as its empty-database case.
--
-- ═══ WIDENING ONLY ════════════════════════════════════════════════════════
-- Every string accepted before is still accepted, so no row that inserts today
-- stops inserting and no existing row can be rejected. The constraint is
-- re-added, never dropped and left off: the closed vocabulary is what stops a
-- typo'd flow opening a second identity namespace and defeating the unique key
-- ("userId", "flow", "batchRunId", "ref") that the anti-duplication claim rests
-- on.
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE "BatchOperation" DROP CONSTRAINT IF EXISTS "BatchOperation_flow_check";

ALTER TABLE "BatchOperation"
  ADD CONSTRAINT "BatchOperation_flow_check"
  CHECK ("flow" IN ('batch-plan', 'batch-post', 'batch-handoff', 'draft-create'));
