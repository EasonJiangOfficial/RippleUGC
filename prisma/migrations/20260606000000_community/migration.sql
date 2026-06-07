-- Community feature: org sub-type discriminator + impersonation audit table.
-- Drift-safe (IF NOT EXISTS guards) — environments that applied the schema
-- manually won't error. Roll-forward only.

-- 1. OrgType enum. CREATE TYPE has no IF NOT EXISTS, so guard with a DO block.
DO $$ BEGIN
  CREATE TYPE "OrgType" AS ENUM ('BRAND', 'COMMUNITY');
EXCEPTION WHEN duplicate_object THEN null;
END $$;

-- 2. User.orgType column, defaulting every existing row to BRAND.
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "orgType" "OrgType" NOT NULL DEFAULT 'BRAND';

-- 3. ImpersonationSession audit table.
CREATE TABLE IF NOT EXISTS "ImpersonationSession" (
  "id"        TEXT NOT NULL,
  "leaderId"  TEXT NOT NULL,
  "creatorId" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "endedAt"   TIMESTAMP(3),
  CONSTRAINT "ImpersonationSession_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ImpersonationSession_leaderId_idx"
  ON "ImpersonationSession"("leaderId");
CREATE INDEX IF NOT EXISTS "ImpersonationSession_creatorId_idx"
  ON "ImpersonationSession"("creatorId");
CREATE INDEX IF NOT EXISTS "ImpersonationSession_leaderId_endedAt_idx"
  ON "ImpersonationSession"("leaderId", "endedAt");

-- FKs (guarded — re-running won't error).
DO $$ BEGIN
  ALTER TABLE "ImpersonationSession"
    ADD CONSTRAINT "ImpersonationSession_leaderId_fkey"
    FOREIGN KEY ("leaderId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "ImpersonationSession"
    ADD CONSTRAINT "ImpersonationSession_creatorId_fkey"
    FOREIGN KEY ("creatorId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
