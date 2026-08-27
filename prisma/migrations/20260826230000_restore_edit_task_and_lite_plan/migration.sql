-- Restore "EditTask" and the LITE plan label — the LAST piece of the 2026-08-26
-- two-authorings collision.
--
-- WHY THIS FILE EXISTS AT ALL:
-- `20260820030443_remove_ultra_plan_and_editor_pool` (main-side) does
-- `DROP TABLE IF EXISTS "EditTask"` and rebuilds `enum Plan` as
-- ('FREE','PRO','MAX','ADMIN'). That migration is ALREADY APPLIED on production,
-- and Prisma runs each migration exactly once — it can never be edited into
-- doing something else, and it can never be un-run. Meanwhile
-- `prisma/schema.prisma` (the destination, and the source of truth) still
-- declares `model EditTask` and `enum Plan { FREE LITE PRO MAX ADMIN }`.
-- So after a clean replay `prisma migrate diff` still exits 2. The ONLY way to
-- reach the schema is a NEW, later-sorting migration that puts both back.
--
-- BOTH OBJECTS ARE REAL, NOT LEFTOVERS:
--   * "EditTask" is load-bearing — `lib/editor/**` (the editor marketplace) reads
--     and writes it. Dropping it was scoped to the Ultra editor POOL, not to the
--     marketplace that outlived it.
--   * LITE is a live plan tier. This branch is the LITE editing work.
--
-- STRICTLY ADDITIVE. One enum label, one table, five indexes, four FKs. Nothing
-- on an existing table is dropped, retyped, or re-defaulted.
--
-- IDEMPOTENT, AND THAT IS LOAD-BEARING. Production HAS applied the dropping
-- migration, so there "EditTask" is genuinely absent and LITE genuinely missing
-- and every statement below does real work. On a database that still HAS them
-- (any tree where the drop never ran) every statement must be a clean no-op —
-- hence IF NOT EXISTS everywhere and pg_constraint guards on the FKs, the same
-- pattern as 20260822120000_batch_operation.
--
-- Column list, index list and FK actions below are VERBATIM from
-- `prisma migrate diff --from-url <replayed-db> --to-schema-datamodel
-- prisma/schema.prisma --script`, so they match the schema exactly.

-- AlterEnum
-- Safe inside Prisma's transaction on PG12+ because nothing in THIS migration
-- USES the new label (that is the 55P04 "unsafe use of new value" trap).
-- Verified by actually replaying this file, not by reasoning about it.
ALTER TYPE "Plan" ADD VALUE IF NOT EXISTS 'LITE';

-- CreateTable
CREATE TABLE IF NOT EXISTS "EditTask" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "campaignId" TEXT,
    "brandId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "editorUserId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "footageReadyAt" TIMESTAMP(3),
    "revisionNote" TEXT,
    "editRevisionCount" INTEGER NOT NULL DEFAULT 0,
    "lastNudgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "EditTask_scheduledPostId_key" ON "EditTask"("scheduledPostId");
CREATE INDEX IF NOT EXISTS "EditTask_brandId_status_idx" ON "EditTask"("brandId", "status");
CREATE INDEX IF NOT EXISTS "EditTask_editorUserId_status_idx" ON "EditTask"("editorUserId", "status");
CREATE INDEX IF NOT EXISTS "EditTask_status_idx" ON "EditTask"("status");
CREATE INDEX IF NOT EXISTS "EditTask_status_claimedAt_idx" ON "EditTask"("status", "claimedAt");

-- AddForeignKey
-- `ADD CONSTRAINT` has no IF NOT EXISTS in Postgres, so each one is fenced on
-- pg_constraint by name.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EditTask_scheduledPostId_fkey') THEN
    ALTER TABLE "EditTask"
      ADD CONSTRAINT "EditTask_scheduledPostId_fkey"
      FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EditTask_creatorUserId_fkey') THEN
    ALTER TABLE "EditTask"
      ADD CONSTRAINT "EditTask_creatorUserId_fkey"
      FOREIGN KEY ("creatorUserId") REFERENCES "User"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EditTask_editorUserId_fkey') THEN
    ALTER TABLE "EditTask"
      ADD CONSTRAINT "EditTask_editorUserId_fkey"
      FOREIGN KEY ("editorUserId") REFERENCES "User"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EditTask_campaignId_fkey') THEN
    ALTER TABLE "EditTask"
      ADD CONSTRAINT "EditTask_campaignId_fkey"
      FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- RLS (post-baseline tables must enable in the same migration — see docs/SECURITY.md).
-- "EditTask" was originally a BASELINE table, so the catalog-wide enablement in
-- 20260717000000_baseline covered it at ITS apply time. A table re-created HERE
-- is not covered by that one-shot scan, so it would come back with RLS DISABLED
-- and exposed through the Supabase anon PostgREST API. Enable it inline.
-- These rows name a creator's edit jobs and the editor claiming them; the only
-- readers are server routes under lib/editor/**, which fence on the session user.
-- Idempotent: ENABLE ROW LEVEL SECURITY on an RLS-enabled table is a no-op, and a
-- REVOKE of a privilege that is not held is a no-op.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EditTask');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EditTask');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EditTask');
  END IF;
END $$;

-- ⛔ DELIBERATELY OMITTED — two things `migrate diff` also printed and this file
-- does NOT do:
--
-- 1. `DROP INDEX "ScheduledPost_publishHandoff_scheduledAt_idx"`.
--    The index is real (created by 20260731130000) but schema.prisma declares no
--    matching `@@index`, so diff wants it gone. Dropping a live index on a hot
--    table to satisfy a modelling gap trades real query performance for a clean
--    diff. It stays. The drift is one index name, and it is visible here.
--
-- 2. Renaming `EscrowMaturityReservationReleaseEvent_maturityReservationId_fke`
--    to `..._maturityReservationI_fkey`. The name Prisma's model implies is 64
--    characters; Postgres truncates identifiers at 63. The database can NEVER
--    hold that name, so no DDL converges — each "fix" just renames it to the
--    other truncation. Cosmetic, permanent, left alone on purpose.
