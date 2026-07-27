-- ─── Enable Row Level Security on 5 advisor-flagged tables ────────────────────
-- Supabase's security advisor flags these public tables as
-- `rls_disabled_in_public` (RLS not enabled): Invoice, InvoiceLineItem,
-- CampaignTrendAlert, RoadmapStepField, RoadmapStepFieldResponse. They predate
-- the RLS-on-new-tables sentinel (prisma/__tests__/rls-new-table-guard.test.ts)
-- and were never covered by the catalog-driven enablement in
-- 20260717000000_baseline on the production database. This brings them in line
-- with the house posture: RLS ENABLED with NO policies — implicit deny for the
-- anon/authenticated PostgREST roles. The app's Prisma connection is the DB
-- superuser with BYPASSRLS, so application behavior is completely unchanged
-- (identical to the other tables the advisor lists as rls_enabled_no_policy).
--
-- Mirrors the role-existence-guarded idiom from
-- 20260717010000_usage_monthly_metering: ENABLE ROW LEVEL SECURITY (the
-- catalog-observable control) always runs, while the belt-and-suspenders
-- REVOKEs are guarded on `anon`/`authenticated` existence so a plain Postgres
-- (docker/CI, a fresh non-Supabase DB) where those roles are absent still
-- replays cleanly via `migrate deploy`. Each table is additionally guarded on
-- pg_tables existence, and ENABLE ROW LEVEL SECURITY is itself idempotent
-- (a no-op if already enabled), so the whole block is fully replay-safe.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  tbl text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH tbl IN ARRAY ARRAY[
    'Invoice',
    'InvoiceLineItem',
    'CampaignTrendAlert',
    'RoadmapStepField',
    'RoadmapStepFieldResponse'
  ] LOOP
    IF EXISTS (
      SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = tbl
    ) THEN
      EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', tbl);
      IF has_anon THEN
        EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', tbl);
      END IF;
      IF has_auth THEN
        EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', tbl);
      END IF;
    END IF;
  END LOOP;
END $$;
