-- ─────────────────────────────────────────────────────────────────────────────
-- hotfix(security): Enable RLS on every table in the public schema
--
-- PURPOSE
--   Supabase exposes every table in the `public` schema through its REST API
--   for the `anon` and `authenticated` roles. Without RLS enabled, anyone who
--   obtains the project URL + anon key (publicly distributable by Supabase
--   design) can read, write, and delete all rows.
--
-- STRATEGY — dynamic loop over pg_tables
--   We iterate `pg_tables` for the `public` schema (excluding Prisma's own
--   `_prisma_migrations` bookkeeping table) and:
--     1. ENABLE ROW LEVEL SECURITY  — with no policies, implicit deny for
--        anon + authenticated. Idempotent.
--     2. REVOKE ALL ... FROM anon, authenticated — defence in depth.
--        Idempotent.
--   Using a dynamic loop instead of a hand-maintained list means:
--     • drift between schema.prisma and the live DB is handled automatically
--     • a missing legacy table (e.g. PaymentMethod, since replaced by
--       PaymentIntegration) does NOT roll the migration back
--     • future tables get locked down if this migration is replayed
--   Finally we REVOKE USAGE on the schema itself so even a future
--   accidentally-granted table privilege is unreachable from the REST API.
--
-- WHO IS UNAFFECTED
--   • Prisma client — connects as the `postgres` superuser which carries
--     BYPASSRLS. RLS is never evaluated for this role.
--   • Supabase service-role key — also BYPASSRLS by Supabase design. Used
--     only for Storage operations (videos bucket) in lib/supabase.ts.
--   • No browser-side Supabase client exists in this project. There is no
--     NEXT_PUBLIC_SUPABASE_ANON_KEY in use.
--
-- SAFE TO RE-RUN
--   ALTER TABLE ... ENABLE ROW LEVEL SECURITY is idempotent.
--   REVOKE on a privilege that was never granted is idempotent.
--   The DO block re-scans pg_tables every run, so newly-added tables are
--   picked up automatically.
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

-- Also block schema-level USAGE for anon + authenticated so the REST API
-- can't reach tables even if a future migration accidentally grants on a
-- specific table. The Prisma postgres superuser owns the schema and is
-- unaffected.
REVOKE USAGE ON SCHEMA public FROM anon, authenticated;
