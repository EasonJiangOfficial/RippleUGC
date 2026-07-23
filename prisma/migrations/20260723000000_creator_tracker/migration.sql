-- Creator progress tracker (feature: brand/community traffic-light tracker).
-- Purely ADDITIVE: a new org-scoped TrackerPhase table (custom phases a
-- brand/community defines in settings) plus nullable per-membership tracker
-- columns on BrandMembership (traffic light, start date, next milestone,
-- bottleneck notes, and the current-phase FK). No backfill needed — every
-- existing membership simply has an empty tracker. Deleting a phase clears its
-- assignments via ON DELETE SET NULL; deleting the org cascades its phases.
-- Label uniqueness is per org (case-insensitive duplicates are rejected at the
-- API boundary; this constraint catches exact duplicates), mirroring
-- MemberStatusDefinition.

-- CreateEnum
CREATE TYPE "TrackerLight" AS ENUM ('GREEN', 'YELLOW', 'RED');

-- AlterTable
ALTER TABLE "BrandMembership" ADD COLUMN     "trackerLight" "TrackerLight",
ADD COLUMN     "trackerStartDate" TIMESTAMP(3),
ADD COLUMN     "trackerMilestone" TEXT,
ADD COLUMN     "trackerNotes" TEXT,
ADD COLUMN     "trackerPhaseId" TEXT;

-- CreateTable
CREATE TABLE "TrackerPhase" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrackerPhase_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TrackerPhase_orgId_sortOrder_idx" ON "TrackerPhase"("orgId", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "TrackerPhase_orgId_label_key" ON "TrackerPhase"("orgId", "label");

-- CreateIndex
CREATE INDEX "BrandMembership_trackerPhaseId_idx" ON "BrandMembership"("trackerPhaseId");

-- AddForeignKey
ALTER TABLE "BrandMembership" ADD CONSTRAINT "BrandMembership_trackerPhaseId_fkey" FOREIGN KEY ("trackerPhaseId") REFERENCES "TrackerPhase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrackerPhase" ADD CONSTRAINT "TrackerPhase_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Row Level Security for the new TrackerPhase table (REQUIRED) ────────────
-- The catalog-wide RLS enablement in 20260717000000_baseline ran its
-- `pg_tables WHERE rowsecurity = false` scan at ITS apply time — BEFORE this
-- migration creates TrackerPhase — and Prisma runs each migration exactly once.
-- Without this block the table would deploy with RLS DISABLED and be exposed
-- via the Supabase anon PostgREST API (docs/SECURITY.md mandates RLS on every
-- new table). BrandMembership already had RLS enabled by the baseline (only the
-- ADD COLUMN above touches it), so only the new table needs it here.
--
-- Copies the baseline's role-existence-guarded idiom VERBATIM: ENABLE ROW LEVEL
-- SECURITY (the catalog-observable control) always runs, while the belt-and-
-- suspenders REVOKEs are guarded on `anon`/`authenticated` existence so a plain
-- Postgres (docker/CI, a fresh non-Supabase DB) where those roles are absent
-- still replays cleanly via `migrate deploy`. On Supabase the behavior is
-- identical to source (RLS with no policies = implicit deny for those roles;
-- the Prisma superuser has BYPASSRLS and is unaffected).
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'TrackerPhase');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'TrackerPhase');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'TrackerPhase');
  END IF;
END $$;
