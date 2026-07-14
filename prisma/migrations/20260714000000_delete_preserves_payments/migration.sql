-- fix/delete-preserves-payments — deleting a financially-active user/brand used
-- to 500 on ON DELETE RESTRICT foreign keys (Prisma P2003). A Payment (and a
-- PayCycleEntry) is accounting/audit data and must SURVIVE the delete instead of
-- blocking it. This migration is ADDITIVE / RELAXING ONLY — it makes the
-- blocking FK columns nullable, switches those FKs from RESTRICT to
-- ON DELETE SET NULL (the parent delete now DETACHES the child instead of being
-- blocked), and adds nullable identity-snapshot columns so a detached Payment
-- stays meaningful. No data is dropped or rewritten; existing rows are untouched.
--
-- Mirrors the established precedent 20260521_payment_campaign_optional (which did
-- the same DROP-NOT-NULL + RESTRICT→SET NULL for Payment.campaignId).
--
-- Blocking FKs to User that were ON DELETE RESTRICT and are relaxed here:
--   Payment_brandId_fkey, Payment_creatorId_fkey  → SET NULL (detach + preserve;
--       the deleted party's identity is snapshotted onto the row first, see
--       lib/user-delete.ts).
--   PayCycleEntry_creatorId_fkey                   → SET NULL (detach; the row's
--       money amounts survive so the BRAND's pay-cycle total stays intact).
-- PayCycle_brandId_fkey is intentionally LEFT as RESTRICT: a brand's own pay
-- cycles are a container the delete routes hard-delete FIRST (cascading their
-- entries/funding/transfers/view-snapshots), mirroring app/api/admin/brands.

-- 1. Relax NOT NULL on the detachable FK columns.
ALTER TABLE "Payment" ALTER COLUMN "brandId" DROP NOT NULL;
ALTER TABLE "Payment" ALTER COLUMN "creatorId" DROP NOT NULL;
ALTER TABLE "PayCycleEntry" ALTER COLUMN "creatorId" DROP NOT NULL;

-- 2. Denormalized identity snapshots of the deleted brand / creator, captured at
--    delete time (lib/user-delete.ts) right before the FK is SET NULL. Nullable,
--    no backfill — existing rows keep NULL until their party is deleted.
ALTER TABLE "Payment" ADD COLUMN "deletedBrandEmail" TEXT;
ALTER TABLE "Payment" ADD COLUMN "deletedBrandName" TEXT;
ALTER TABLE "Payment" ADD COLUMN "deletedCreatorEmail" TEXT;
ALTER TABLE "Payment" ADD COLUMN "deletedCreatorName" TEXT;

-- 3. Recreate the blocking FKs with ON DELETE SET NULL (were ON DELETE RESTRICT).
--    DROP + re-ADD is the only way to change a Postgres FK's ON DELETE action;
--    the column data is untouched. Constraint names follow Prisma's
--    <table>_<column>_fkey convention; all three were verified to exist verbatim
--    against the PRODUCTION pg_constraint catalog on 2026-07-13
--    (Payment_brandId_fkey, Payment_creatorId_fkey, PayCycleEntry_creatorId_fkey).
--    IF EXISTS keeps the migration idempotent/robust against any name drift.
ALTER TABLE "Payment" DROP CONSTRAINT IF EXISTS "Payment_brandId_fkey";
ALTER TABLE "Payment"
  ADD CONSTRAINT "Payment_brandId_fkey"
  FOREIGN KEY ("brandId") REFERENCES "User"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Payment" DROP CONSTRAINT IF EXISTS "Payment_creatorId_fkey";
ALTER TABLE "Payment"
  ADD CONSTRAINT "Payment_creatorId_fkey"
  FOREIGN KEY ("creatorId") REFERENCES "User"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PayCycleEntry" DROP CONSTRAINT IF EXISTS "PayCycleEntry_creatorId_fkey";
ALTER TABLE "PayCycleEntry"
  ADD CONSTRAINT "PayCycleEntry_creatorId_fkey"
  FOREIGN KEY ("creatorId") REFERENCES "User"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
