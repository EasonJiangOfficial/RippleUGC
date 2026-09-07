-- Detach an EditRequest from its creator instead of cascading with them.
--
-- Owner ruling 2026-09-03: "creators should be able to delete their account if
-- they have no outstanding jobs pending, they can have editing jobs completed,
-- fix the relations".
--
-- ═══ WHY THE OLD PAIR COULD NEVER COMPLETE ═════════════════════════════════
-- "EditRequest"."creatorUserId" was NOT NULL with ON DELETE CASCADE, while
-- "EditorEarning"."editRequestId" is ON DELETE RESTRICT (deliberately: an
-- accrual is the record that an editor was paid, and it must survive its
-- request being tidied up). Deleting a creator therefore tried to cascade into
-- a row Postgres refuses to remove, and the whole DELETE failed with a foreign
-- key violation (Prisma P2003).
--
-- The account-delete route had already cancelled that user's Stripe
-- subscription by the time the DELETE ran, so the failure was not merely a
-- 500: the creator lost their subscription AND kept an account they could not
-- delete (RUGC-B-P1-03).
--
-- SET NULL fixes the direction of the cascade rather than the symptom. The
-- request row survives, detached; the EditorEarning under it is untouched, so
-- the editor still gets paid and the payout history stays intact. This is the
-- same shape "EditRequestIssue"."actorUserId" already uses - the record of what
-- was done outlives the person who asked for it.
--
-- OUTSTANDING work still blocks the delete in application code
-- (assertNoOutstandingEditRequests, lib/user-delete.ts, a 409 raised BEFORE
-- Stripe is touched), so a NULL here is only ever reachable on a DELIVERED or
-- CANCELLED request. Nothing else writes NULL: submitEditRequest requires a
-- session.
--
-- ═══ ORDERING ══════════════════════════════════════════════════════════════
-- "EditRequest" does not exist on production yet - it is created by
-- 20260730010000_editor_marketplace, which is still PENDING. This migration's
-- timestamp sorts after it, so on a fresh database the table exists by the time
-- we get here. Every statement is guarded so this is also replayable against a
-- database where it has already run.
--
-- No backfill and no data change: every existing row keeps the creator it has.
-- Dropping NOT NULL and swapping a foreign key's action are catalog-only edits
-- (no table rewrite), so the ACCESS EXCLUSIVE lock is held only for as long as
-- the catalog update takes.

-- 1) The column becomes nullable. `DROP NOT NULL` is idempotent in Postgres:
--    running it against an already-nullable column is a no-op, not an error.
ALTER TABLE "EditRequest" ALTER COLUMN "creatorUserId" DROP NOT NULL;

-- 2) Replace the foreign key's delete action. Postgres has no
--    "ALTER CONSTRAINT ... ON DELETE", so the constraint is dropped and re-added
--    under the SAME name Prisma expects ("EditRequest_creatorUserId_fkey"),
--    matching how 20260730010000 created it.
--
--    Guarded on the constraint's CURRENT action so a re-run is a no-op: `confdeltype`
--    is 'c' for CASCADE and 'n' for SET NULL. If it is already 'n' there is nothing
--    to do, and we must not drop and re-add a constraint needlessly (that would
--    re-validate every row under an ACCESS EXCLUSIVE lock).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_creatorUserId_fkey'
      AND conrelid = '"EditRequest"'::regclass
      AND confdeltype <> 'n'
  ) THEN
    ALTER TABLE "EditRequest" DROP CONSTRAINT "EditRequest_creatorUserId_fkey";
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_creatorUserId_fkey'
      AND conrelid = '"EditRequest"'::regclass
  ) THEN
    ALTER TABLE "EditRequest"
      ADD CONSTRAINT "EditRequest_creatorUserId_fkey"
      FOREIGN KEY ("creatorUserId") REFERENCES "User"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
