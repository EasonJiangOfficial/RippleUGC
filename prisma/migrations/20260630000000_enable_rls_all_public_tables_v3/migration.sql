-- ─────────────────────────────────────────────────────────────────────────────
-- hotfix(security): Re-enable RLS on EVERY public table currently missing it (v3)
--
-- WHY (recurring Supabase `rls_disabled_in_public` CRITICAL alert)
--   Supabase exposes every `public`-schema table through its PostgREST REST API
--   for the `anon` + `authenticated` roles. A table with Row Level Security
--   DISABLED is readable/writable by anyone holding the project URL + anon key.
--
--   Prisma migrations run exactly ONCE, so the prior lockdowns
--   (20260526000000_enable_rls_on_public_tables and
--    20260609110000_enable_rls_all_public_tables) only covered tables that
--   existed when they applied. Every table created by a LATER migration was
--   created WITHOUT RLS and Supabase keeps re-flagging the project. Tables added
--   since 2026-06-09 that this migration locks down include (non-exhaustive):
--     Stripe Connect (PayCycleFunding, PayoutTransfer, ConnectedPayoutAccount,
--       CreatorPayoutInfo, BrandFundingSource, …), SapientScan, CreatorInquiry,
--       SavedCreator, SocialAccountFingerprint, and the community courses/roadmap
--       set (Course, CourseModule, Lesson, LessonProgress, Roadmap, RoadmapStep,
--       RoadmapStepProgress, RoadmapWeek). The catalog re-scan below catches any
--       others too.
--
-- STRATEGY — dynamic loop over pg_tables WHERE rowsecurity = false
--   Re-scan the catalog at apply time and enable RLS on any public table that
--   still has it disabled (excluding Prisma's own `_prisma_migrations`). For
--   each, also REVOKE ALL from anon + authenticated as defence-in-depth. No
--   permissive policies are created, so RLS-on + zero-policies = deny-all for
--   anon + authenticated.
--
-- WHO IS UNAFFECTED (verified — this pattern has shipped to this prod DB twice)
--   • Prisma client — connects as the `postgres` superuser which carries
--     BYPASSRLS; RLS is never evaluated for it, so all app queries work unchanged.
--   • Supabase service-role key — also BYPASSRLS; used ONLY for Storage
--     (videos bucket) in lib/supabase.ts. There is no browser-side / anon
--     Supabase client and no `.from(table)` REST read in the codebase, so
--     nothing legitimate loses access.
--
-- SAFE TO RE-RUN / IDEMPOTENT
--   • ALTER TABLE … ENABLE ROW LEVEL SECURITY is idempotent; the
--     `rowsecurity = false` filter skips already-locked tables.
--   • REVOKE on a never-granted privilege is a no-op.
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
-- REST API cannot reach tables even if a future migration accidentally grants on
-- a specific table. The Prisma `postgres` superuser owns the schema and is
-- unaffected. Idempotent.
REVOKE USAGE ON SCHEMA public FROM anon, authenticated;
