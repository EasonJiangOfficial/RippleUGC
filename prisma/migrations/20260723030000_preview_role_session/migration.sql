-- "Preview as a team-member role" audit table. An org OWNER previews the
-- permission surface of a non-owner seat (read-only; caps the owner's effective
-- teamRole). Purely ADDITIVE — a new org-scoped PreviewRoleSession table, no
-- backfill. Deleting the org (or the target user) cascades its rows.
-- Timestamp sorts after the Wise gate (20260722000000) and the analytics flag
-- (20260723020000). DO NOT run against a DB — deploy is out-of-band.

-- CreateTable
CREATE TABLE "PreviewRoleSession" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "targetUserId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "PreviewRoleSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PreviewRoleSession_orgId_idx" ON "PreviewRoleSession"("orgId");

-- CreateIndex
CREATE INDEX "PreviewRoleSession_targetUserId_idx" ON "PreviewRoleSession"("targetUserId");

-- CreateIndex
CREATE INDEX "PreviewRoleSession_orgId_endedAt_idx" ON "PreviewRoleSession"("orgId", "endedAt");

-- AddForeignKey
ALTER TABLE "PreviewRoleSession" ADD CONSTRAINT "PreviewRoleSession_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreviewRoleSession" ADD CONSTRAINT "PreviewRoleSession_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Row Level Security for the new PreviewRoleSession table (REQUIRED) ──────
-- The baseline RLS enablement scan ran BEFORE this migration creates the table,
-- and Prisma runs each migration once. Without this block the table would
-- deploy with RLS DISABLED and be exposed via the Supabase anon PostgREST API
-- (docs/SECURITY.md mandates RLS on every new table). Copies the baseline's
-- role-existence-guarded idiom VERBATIM so a plain Postgres (docker/CI) without
-- anon/authenticated roles still replays cleanly.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'PreviewRoleSession');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'PreviewRoleSession');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'PreviewRoleSession');
  END IF;
END $$;
