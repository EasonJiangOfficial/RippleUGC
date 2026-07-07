-- ─────────────────────────────────────────────────────────────────────────────
-- hotfix(security): Re-enable RLS on EVERY public table currently missing it (v4)
--
-- Catches tables added after 20260630000000_enable_rls_all_public_tables_v3:
--   UltraLead, SponsoredCampaignClick, RefreshTarget/RefreshTag/RefreshTagOnTarget,
--   CampaignRefreshLink, ReferralProgramSettings, ReferralCommission,
--   ReferralWithdrawal, ReferralAttribution, CreatorReferralCode,
--   EditorTrendAlert, VaTrendAlert — and any future tables still missing RLS.
--
-- Idempotent: scans pg_tables WHERE rowsecurity = false at apply time.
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

REVOKE USAGE ON SCHEMA public FROM anon, authenticated;
