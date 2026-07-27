-- Progress log (feature: daily member journal — self-report + leader notes).
-- Purely ADDITIVE: a new append-only ProgressLogEntry table, one row per
-- dated entry. Deliberately NO "one entry per day" unique constraint (see
-- lib/org/progress-log.ts) — a member checking in twice in a day gets two
-- rows, never a silent overwrite. Three separate FKs to User: brandId (the
-- acting org), creatorId (the member the entry is about), authorUserId (who
-- actually wrote it — the session user, never the org id for LEADER entries).
-- Deleting the org, the member, or the author cascades their entries.

-- CreateEnum
CREATE TYPE "ProgressLogAuthorRole" AS ENUM ('MEMBER', 'LEADER');

-- CreateTable
CREATE TABLE "ProgressLogEntry" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "authorRole" "ProgressLogAuthorRole" NOT NULL,
    "authorUserId" TEXT NOT NULL,
    "entryDate" TIMESTAMP(3) NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProgressLogEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProgressLogEntry_brandId_creatorId_entryDate_idx" ON "ProgressLogEntry"("brandId", "creatorId", "entryDate");

-- CreateIndex
CREATE INDEX "ProgressLogEntry_creatorId_entryDate_idx" ON "ProgressLogEntry"("creatorId", "entryDate");

-- CreateIndex
CREATE INDEX "ProgressLogEntry_authorUserId_idx" ON "ProgressLogEntry"("authorUserId");

-- AddForeignKey
ALTER TABLE "ProgressLogEntry" ADD CONSTRAINT "ProgressLogEntry_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProgressLogEntry" ADD CONSTRAINT "ProgressLogEntry_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProgressLogEntry" ADD CONSTRAINT "ProgressLogEntry_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Row Level Security for the new ProgressLogEntry table (REQUIRED) ────────
-- The catalog-wide RLS enablement in 20260717000000_baseline ran its
-- `pg_tables WHERE rowsecurity = false` scan at ITS apply time — BEFORE this
-- migration creates ProgressLogEntry — and Prisma runs each migration exactly
-- once. Without this block the table would deploy with RLS DISABLED and be
-- exposed via the Supabase anon PostgREST API (docs/SECURITY.md mandates RLS
-- on every new table). Copies the baseline's role-existence-guarded idiom
-- VERBATIM (see 20260723000000_creator_tracker for the same pattern): ENABLE
-- ROW LEVEL SECURITY always runs, while the belt-and-suspenders REVOKEs are
-- guarded on `anon`/`authenticated` existence so a plain Postgres (docker/CI,
-- a fresh non-Supabase DB) where those roles are absent still replays cleanly
-- via `migrate deploy`. On Supabase the behavior is identical to source (RLS
-- with no policies = implicit deny for those roles; the Prisma superuser has
-- BYPASSRLS and is unaffected).
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'ProgressLogEntry');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'ProgressLogEntry');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'ProgressLogEntry');
  END IF;
END $$;
