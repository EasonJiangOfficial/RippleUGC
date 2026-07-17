-- Fix-round R (REPACKAGED as a follow-up migration): Wise-eligibility CUTOVER
-- shim — a TEMPORARY trigger + a post-install catch-up backfill.
--
-- ── Why this is a SEPARATE migration, not edited into 20260716220000 ─────────
-- The trigger was originally appended to 20260716220000_payout_settlement_provenance.
-- Editing a migration that a prior deploy may already have recorded as applied is unsafe:
-- `prisma migrate deploy` only executes PENDING migrations — it would warn that the file
-- changed but NEVER re-run it, so the trigger would silently never install. Prisma's own
-- rule (docs/RUNBOOK.md, "Never edit a migration that has already been applied") is: ship
-- corrections as a NEW follow-up migration. This file is that follow-up. The one-shot
-- `wiseEligibleAtClose` backfill stays in 20260716220000, byte-for-byte unchanged.
--
-- ── Why install-trigger-THEN-catch-up (the ordering is load-bearing) ─────────
-- The cutover race: 20260716220000's one-shot backfill is a SNAPSHOT at migrate-deploy time.
-- Vercel (build step) and the Railway worker (release step) cut over to the new close-tx
-- `wiseEligibleAtClose` stamp INDEPENDENTLY, so there is a window in which the migration has
-- committed (backfill done) but OLD code is still closing cycles — those closes write Wise
-- Payment rows with the column default false and are never revisited (resolve, un-stamp,
-- retry endpoint AND the strand observer all gate on the flag, so those creators are silently
-- skipped). The FIX is to (1) create the function, (2) install the trigger, then (3) run the
-- catch-up AFTER installation — all inside ONE transaction whose SHARE ROW EXCLUSIVE lock on
-- "PayCycle" (taken by CREATE TRIGGER) blocks every concurrent close until COMMIT:
--   • a close that committed BEFORE we took the lock → its rows are false → caught by the
--     catch-up UPDATE (step 3), which runs while we still hold the lock;
--   • a close that would run DURING the migration → blocked by the lock until COMMIT;
--   • a close AFTER COMMIT → the trigger is live → stamped by the trigger.
-- No interval is left uncovered, and there is NO DROP/CREATE replay window (the earlier
-- packaging's backfill-before-trigger ordering left exactly such a gap — codex HIGH #2).
--
-- ── Bounded DDL lock (codex MEDIUM #3) ──────────────────────────────────────
-- CREATE TRIGGER takes a SHARE ROW EXCLUSIVE lock on "PayCycle"; unbounded, its acquisition
-- can stall the whole deploy behind a long-running writer (and stall subsequent writers).
-- `SET LOCAL lock_timeout` bounds the wait and is scoped to THIS transaction only — it is
-- reset at COMMIT/ROLLBACK, so it can never leak onto a later migration sharing the same
-- connection (a session-level `SET` would). On timeout the statement errors, the whole
-- transaction rolls back, `prisma migrate deploy` fails with NOTHING applied (atomic — see
-- the explicit BEGIN/COMMIT below), and the deploy is retried in a quiet window per the
-- RUNBOOK ("Wise-eligibility cutover shim" → on-timeout retry procedure).
--
-- ── Transactionality ────────────────────────────────────────────────────────
-- Prisma Migrate does NOT wrap PostgreSQL migrations in a transaction by default (unlike SQL
-- Server / Azure SQL, which it does wrap); for PostgreSQL you opt in by adding BEGIN/COMMIT
-- to the migration SQL (verified against current Prisma docs, 2026-07). The explicit BEGIN;
-- … COMMIT; below is therefore load-bearing here: it makes the function+trigger+catch-up
-- atomic AND is required for `SET LOCAL lock_timeout` to take effect (SET LOCAL is a no-op
-- outside a transaction block). This mirrors the repo's established convention (e.g.
-- 20260617010000_stripe_connect_phase1b).
--
-- This shim is TEMPORARY: drop it in the first post-cutover migration once BOTH Vercel and
-- the Railway worker run the new close-tx stamp (docs/RUNBOOK.md documents the drop + verify).
BEGIN;

-- Bound the CREATE TRIGGER lock acquisition (scoped to this tx only).
SET LOCAL lock_timeout = '5s';

-- (1) Create/replace the backing function FIRST. It stamps THIS cycle's Wise Payment rows
-- using the EXACT predicate of the 20260716220000 one-shot backfill, so an old-code close in
-- the cutover window is stamped identically to what the snapshot would have caught. It writes
-- "Payment" (never "PayCycle"), so it cannot recurse. AFTER trigger → return value ignored.
CREATE OR REPLACE FUNCTION tmp_wise_eligibility_cutover_fn()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE "Payment"
     SET "wiseEligibleAtClose" = true
   WHERE "payCycleId" = NEW."id"
     AND "provider" = 'WISE'
     AND "status" IN ('PENDING', 'APPROVED')
     AND "wiseEligibleAtClose" = false;
  RETURN NULL; -- AFTER trigger: return value is ignored
END;
$$;

-- (2) Install the trigger. It fires at the close-INSTANT
-- (WHEN OLD.status <> CLOSED AND NEW.status = CLOSED), where "provider" still reflects the
-- close-time stamp — never a generic post-close provider fallback (provider is mutable and
-- spoofable post-close; this never reads it after close). Idempotent create (DROP IF EXISTS
-- targets ONLY our own new trigger name). It is a no-op for new-code closes: the new close
-- path stamps the frozen eligible set true INSIDE the close tx before the PayCycle status
-- UPDATE, so those rows already carry true and the function's `= false` guard skips them.
DROP TRIGGER IF EXISTS tmp_wise_eligibility_cutover ON "PayCycle";
CREATE TRIGGER tmp_wise_eligibility_cutover
  AFTER UPDATE ON "PayCycle"
  FOR EACH ROW
  WHEN (OLD."status" IS DISTINCT FROM 'CLOSED' AND NEW."status" = 'CLOSED')
  EXECUTE FUNCTION tmp_wise_eligibility_cutover_fn();

-- (3) Catch-up backfill AFTER trigger installation — closes the cutover race. This stamps any
-- cycle CLOSED (by old code) between 20260716220000's snapshot and this trigger going live,
-- using the SAME predicate as that one-shot backfill. Because it runs while the transaction
-- still holds the CREATE TRIGGER lock, no concurrent close can slip a false row past it: such
-- closes are blocked until COMMIT and are then covered by the now-live trigger. Idempotent
-- (`wiseEligibleAtClose = false` guard). Deliberately NO payoutRoute filter — provider=WISE is
-- the stable close-time discriminator (legacy NULL-route cycles must be covered), matching
-- the 20260716220000 backfill exactly.
UPDATE "Payment" AS p
SET "wiseEligibleAtClose" = true
FROM "PayCycle" AS c
WHERE p."payCycleId" = c."id"
  AND c."status" = 'CLOSED'
  AND p."provider" = 'WISE'
  AND p."status" IN ('PENDING', 'APPROVED')
  AND p."wiseEligibleAtClose" = false;

COMMIT;
