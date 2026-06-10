-- Admin "Log in as" (full act-as impersonation): audit table.
-- Additive + drift-safe (IF NOT EXISTS / duplicate_object guards) — mirrors
-- the community ImpersonationSession migration (20260606000000_community).
-- Roll-forward only. Deliberately a SEPARATE table from ImpersonationSession:
-- the admin trust model (mutations allowed, admin-bound cookie, guardrails)
-- must never share rows with the read-only community "View as" model.

CREATE TABLE IF NOT EXISTS "AdminImpersonationSession" (
  "id"           TEXT NOT NULL,
  "adminId"      TEXT NOT NULL,
  "targetUserId" TEXT NOT NULL,
  "reason"       TEXT,
  "startedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "endedAt"      TIMESTAMP(3),
  CONSTRAINT "AdminImpersonationSession_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AdminImpersonationSession_adminId_idx"
  ON "AdminImpersonationSession"("adminId");
CREATE INDEX IF NOT EXISTS "AdminImpersonationSession_targetUserId_idx"
  ON "AdminImpersonationSession"("targetUserId");
CREATE INDEX IF NOT EXISTS "AdminImpersonationSession_adminId_endedAt_idx"
  ON "AdminImpersonationSession"("adminId", "endedAt");

-- FKs (guarded — re-running won't error).
DO $$ BEGIN
  ALTER TABLE "AdminImpersonationSession"
    ADD CONSTRAINT "AdminImpersonationSession_adminId_fkey"
    FOREIGN KEY ("adminId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "AdminImpersonationSession"
    ADD CONSTRAINT "AdminImpersonationSession_targetUserId_fkey"
    FOREIGN KEY ("targetUserId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

-- RLS lockdown — same posture as every other public table (see
-- 20260609110000_enable_rls_all_public_tables): RLS on, zero policies
-- (implicit deny-all for anon/authenticated), REVOKE as defence-in-depth.
-- Prisma connects as postgres (BYPASSRLS) so app queries are unaffected.
ALTER TABLE "AdminImpersonationSession" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "AdminImpersonationSession" FROM anon, authenticated;
