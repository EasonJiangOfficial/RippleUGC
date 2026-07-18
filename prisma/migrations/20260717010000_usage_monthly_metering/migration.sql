-- Per-user cost dashboard metering (2026-07 design). Adds the dimensional
-- UsageMonthly rollup table (lib/usage/meter.ts is the sole writer) and
-- EmailOutbox.costOwnerUserId (cost-attribution tag set by producers at
-- enqueue; see lib/email/outbox.ts). Generated via `prisma migrate diff
-- --from-migrations ./prisma/migrations --to-schema-datamodel
-- prisma/schema.prisma --shadow-database-url <local> --script` per
-- prisma/migrations/README.md.

-- AlterTable
ALTER TABLE "EmailOutbox" ADD COLUMN     "costOwnerUserId" TEXT;

-- CreateTable
CREATE TABLE "UsageMonthly" (
    "id" TEXT NOT NULL,
    "attributionKey" TEXT NOT NULL,
    "userId" TEXT,
    "month" DATE NOT NULL,
    "provider" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "model" TEXT NOT NULL DEFAULT '',
    "unit" TEXT NOT NULL,
    "quantity" BIGINT NOT NULL DEFAULT 0,
    "estimatedQty" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UsageMonthly_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UsageMonthly_month_idx" ON "UsageMonthly"("month");

-- CreateIndex
CREATE INDEX "UsageMonthly_userId_month_idx" ON "UsageMonthly"("userId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "UsageMonthly_attributionKey_month_provider_operation_model__key" ON "UsageMonthly"("attributionKey", "month", "provider", "operation", "model", "unit");

-- AddForeignKey
ALTER TABLE "UsageMonthly" ADD CONSTRAINT "UsageMonthly_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── Row Level Security for the new UsageMonthly table (REQUIRED) ─────────────
-- The catalog-wide RLS enablement in 20260717000000_baseline runs its
-- `pg_tables WHERE rowsecurity = false` scan at ITS apply time — BEFORE this
-- migration creates UsageMonthly — and Prisma runs each migration exactly once.
-- Without this block UsageMonthly would deploy with RLS DISABLED and be exposed
-- via the Supabase anon PostgREST API (docs/SECURITY.md mandates RLS on every
-- new table; Supabase re-raises the CRITICAL `rls_disabled_in_public` alert).
-- EmailOutbox already had RLS enabled by the baseline (only the ADD COLUMN above
-- touches it), so only the new table needs it here.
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

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'UsageMonthly');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'UsageMonthly');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'UsageMonthly');
  END IF;
END $$;

