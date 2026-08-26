-- Remove the ULTRA plan tier and the Ultra editor POOL.
--
-- ⚠️ WRITTEN, NOT APPLIED. Run it deliberately:
--     npx prisma migrate deploy     (against the target database)
--
-- SAFETY (verified against production on 2026-08-19, read-only):
--   plan distribution  MAX 156 · FREE 20 · PRO 3 · ADMIN 3 · ULTRA 0
--   "EditTask"         0 rows
--   "UltraApplication" / "UltraLead" / "UltraWaitlist" / "VaInvite" — Ultra-only
-- So this drops no live customer and no in-flight work. It IS destructive: the
-- tables and the enum value are removed and cannot be recovered without a
-- restore. Take a snapshot first.
--
-- If ANY row still has plan = 'ULTRA' when this runs, step 3 fails (the USING
-- cast finds no matching label) and the whole migration rolls back. That is
-- deliberate — it refuses rather than silently rewriting a live user's plan.

-- 1. Drop the Ultra-only tables (all empty in production).
DROP TABLE IF EXISTS "EditTask";
DROP TABLE IF EXISTS "UltraApplication";
DROP TABLE IF EXISTS "UltraLead";
DROP TABLE IF EXISTS "UltraWaitlist";
DROP TABLE IF EXISTS "VaInvite";

-- 2. Drop the enum that only UltraApplication used.
DROP TYPE IF EXISTS "UltraApplicationStatus";

-- 3. Remove ULTRA from enum Plan. Postgres cannot drop an enum label, so this
--    is the standard create-new / re-point / swap dance. "User"."plan" is the
--    ONLY column typed Plan (verified: no other model declares it).
ALTER TYPE "Plan" RENAME TO "Plan_old";

CREATE TYPE "Plan" AS ENUM ('FREE', 'PRO', 'MAX', 'ADMIN');

ALTER TABLE "User"
  ALTER COLUMN "plan" DROP DEFAULT,
  ALTER COLUMN "plan" TYPE "Plan" USING ("plan"::text::"Plan"),
  ALTER COLUMN "plan" SET DEFAULT 'FREE';

DROP TYPE "Plan_old";
