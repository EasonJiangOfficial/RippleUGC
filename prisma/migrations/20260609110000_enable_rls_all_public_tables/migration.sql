-- ─────────────────────────────────────────────────────────────────────────────
-- hotfix(security): Re-enable RLS on EVERY public table currently missing it
--
-- WHY (recurring Supabase `rls_disabled_in_public` CRITICAL alert)
--   Supabase exposes every table in the `public` schema through its PostgREST
--   REST API for the `anon` + `authenticated` roles. Any table with Row Level
--   Security DISABLED is readable/writable by anyone holding the project URL +
--   anon key (publicly distributable by Supabase design). Supabase flags each
--   such table as `rls_disabled_in_public`.
--
--   The original lockdown lives in 20260526000000_enable_rls_on_public_tables.
--   Prisma migrations run exactly ONCE — that migration enabled RLS only on the
--   tables that existed when it was applied. Every table added by a LATER
--   migration (SystemAlert, StripeEvent, EmailOutbox, EnrichmentBatchRun,
--   ImpersonationSession, TrustedDevice, UsageSnapshot, BrandMonthlyDownloads,
--   CampaignMessaging, CreatorApprovalChannel, ApprovalRecord, …) was created
--   WITHOUT RLS, so Supabase keeps re-flagging the project.
--
-- STRATEGY — dynamic loop over pg_tables WHERE rowsecurity = false
--   Re-scan the catalog at apply time and enable RLS on any public table that
--   still has it disabled (excluding Prisma's own `_prisma_migrations`
--   bookkeeping table). For each such table we also REVOKE ALL from anon +
--   authenticated as defence-in-depth. No permissive policies are created, so
--   with RLS on and zero policies the implicit result is deny-all for
--   anon + authenticated.
--
--   Filtering on `rowsecurity = false` keeps the migration cheap to re-run and
--   makes the intent explicit: only touch tables that are actually exposed.
--   Because it re-scans the catalog every run, replaying it future-proofs any
--   newly-added table as well.
--
-- WHO IS UNAFFECTED
--   • Prisma client — connects as the `postgres` superuser which carries
--     BYPASSRLS. RLS is never evaluated for this role, so all app queries work
--     unchanged.
--   • Supabase service-role key — also BYPASSRLS by Supabase design. Used ONLY
--     for Storage operations (videos bucket) in lib/supabase.ts. There is no
--     browser-side / anon Supabase client and no `.from(table)` REST read in
--     the codebase, so nothing legitimate loses access.
--
-- SAFE TO RE-RUN / IDEMPOTENT
--   • ALTER TABLE … ENABLE ROW LEVEL SECURITY is idempotent (and the
--     `rowsecurity = false` filter skips already-enabled tables anyway).
--   • REVOKE on a privilege that was never granted is a no-op.
--   • REVOKE USAGE ON SCHEMA is idempotent.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename <> '_prisma_migrations'
      AND rowsecurity = false
  LOOP
    EXECUTE format(
      'ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',
      'public',
      r.tablename
    );
    EXECUTE format(
      'REVOKE ALL ON TABLE %I.%I FROM anon, authenticated',
      'public',
      r.tablename
    );
  END LOOP;
END $$;

-- Defence in depth: block schema-level USAGE for anon + authenticated so the
-- REST API cannot reach tables even if a future migration accidentally grants
-- on a specific table. The Prisma `postgres` superuser owns the schema and is
-- unaffected. Idempotent.
REVOKE USAGE ON SCHEMA public FROM anon, authenticated;
