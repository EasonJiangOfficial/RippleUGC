-- ─────────────────────────────────────────────────────────────────────────────
-- hotfix(security): Enable RLS on all public-schema tables
--
-- PURPOSE
--   Supabase exposes every table in the `public` schema through its REST API
--   for the `anon` and `authenticated` roles. Without RLS enabled, anyone who
--   obtains the project URL + anon key (publicly distributable by Supabase
--   design) can read, write, and delete all rows.
--
-- STRATEGY — Option A + belt-and-suspenders REVOKE
--   1. ENABLE ROW LEVEL SECURITY on every table: with RLS on and no permissive
--      policy, `anon` and `authenticated` see zero rows (implicit deny).
--   2. REVOKE ALL on each table from anon + authenticated: defence in depth —
--      blocks access even if a future migration accidentally adds a permissive
--      policy before the team has added a proper policy.
--
-- WHO IS UNAFFECTED
--   • Prisma client  — connects as the `postgres` superuser which has
--     BYPASSRLS. RLS is never evaluated for this role.
--   • Supabase service-role key — also has BYPASSRLS by Supabase design.
--     Used only for Storage operations (videos bucket) in lib/supabase.ts;
--     does not touch table data directly.
--   • No browser-side Supabase client exists in this project. There is no
--     NEXT_PUBLIC_SUPABASE_ANON_KEY in use.
--
-- SAFE TO RE-RUN
--   ALTER TABLE ... ENABLE ROW LEVEL SECURITY is idempotent (no-op if already
--   enabled). REVOKE is idempotent (no-op if privilege not held).
--
-- DRIFT NOTE
--   The following tables appear in schema.prisma but have no CREATE TABLE in
--   the migration history (they were baselined via `prisma db push` before the
--   migration baseline was established). They ARE included here so they are
--   locked down too. Investigate the drift separately — do NOT remove them:
--     BrandMembership, BrandTeamMember, BrandInvite, CampaignDocument,
--     CreatorPayoutInfo, DriveWatchFolder, Feedback, Notification,
--     PayCycle, PayCycleEntry, PaymentIntegration, PaymentTransaction,
--     PostComment
--
--   `PaymentMethod` appears in 0_init migration SQL but NOT in the current
--   schema.prisma — it was likely replaced by PaymentIntegration in an
--   untracked baseline. It is included here out of caution; if the table no
--   longer exists the statement will error, which is preferable to silently
--   leaving it open. Remove the PaymentMethod lines if `prisma migrate deploy`
--   reports "relation does not exist" for that table.
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

-- ─── Enable RLS ───────────────────────────────────────────────────────────────

ALTER TABLE "User"                       ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Account"                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Session"                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE "VerificationToken"          ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Campaign"                   ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ConnectedAccount"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Video"                      ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ScheduledPost"              ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PostTarget"                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PostLog"                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EngagementSession"          ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EngagementAction"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SiteSettings"              ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PlatformPost"               ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PublicCreator"              ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PublicCreatorVideo"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InspirationSource"          ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InspirationVideo"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Niche"                      ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrendingFormat"             ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrendingFormatNiche"        ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrendingFormatExampleVideo" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrendVideo"                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrendVideoMetric"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrendAskQuery"              ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Payment"                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE "UnifiedVideo"               ENABLE ROW LEVEL SECURITY;
ALTER TABLE "UnifiedVideoLink"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PlatformPostHash"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MatchExclusion"             ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DebugRequest"               ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CampaignMessaging"          ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DriveWatchFolder"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ApprovalRecord"             ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Feedback"                   ENABLE ROW LEVEL SECURITY;
ALTER TABLE "BrandMembership"            ENABLE ROW LEVEL SECURITY;
ALTER TABLE "BrandTeamMember"            ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PayCycle"                   ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PayCycleEntry"              ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CampaignDocument"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PostComment"                ENABLE ROW LEVEL SECURITY;
ALTER TABLE "BrandInvite"                ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Notification"               ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PaymentIntegration"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CreatorPayoutInfo"          ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PaymentTransaction"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Portfolio"                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PortfolioAsset"             ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PortfolioBrand"             ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PortfolioSettings"          ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PortfolioMagicLink"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PortfolioJob"               ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PortfolioJobLog"            ENABLE ROW LEVEL SECURITY;
-- Legacy table from 0_init baseline — may no longer exist if replaced by
-- PaymentIntegration. Remove this line if migrate deploy errors on it.
ALTER TABLE "PaymentMethod"              ENABLE ROW LEVEL SECURITY;

-- ─── Belt-and-suspenders: revoke Supabase REST roles ─────────────────────────
-- Blocks anon/authenticated even if a future migration adds a permissive policy
-- before a real RLS policy is in place.

REVOKE ALL ON TABLE "User"                       FROM anon, authenticated;
REVOKE ALL ON TABLE "Account"                    FROM anon, authenticated;
REVOKE ALL ON TABLE "Session"                    FROM anon, authenticated;
REVOKE ALL ON TABLE "VerificationToken"          FROM anon, authenticated;
REVOKE ALL ON TABLE "Campaign"                   FROM anon, authenticated;
REVOKE ALL ON TABLE "ConnectedAccount"           FROM anon, authenticated;
REVOKE ALL ON TABLE "Video"                      FROM anon, authenticated;
REVOKE ALL ON TABLE "ScheduledPost"              FROM anon, authenticated;
REVOKE ALL ON TABLE "PostTarget"                 FROM anon, authenticated;
REVOKE ALL ON TABLE "PostLog"                    FROM anon, authenticated;
REVOKE ALL ON TABLE "EngagementSession"          FROM anon, authenticated;
REVOKE ALL ON TABLE "EngagementAction"           FROM anon, authenticated;
REVOKE ALL ON TABLE "SiteSettings"              FROM anon, authenticated;
REVOKE ALL ON TABLE "PlatformPost"               FROM anon, authenticated;
REVOKE ALL ON TABLE "PublicCreator"              FROM anon, authenticated;
REVOKE ALL ON TABLE "PublicCreatorVideo"         FROM anon, authenticated;
REVOKE ALL ON TABLE "InspirationSource"          FROM anon, authenticated;
REVOKE ALL ON TABLE "InspirationVideo"           FROM anon, authenticated;
REVOKE ALL ON TABLE "Niche"                      FROM anon, authenticated;
REVOKE ALL ON TABLE "TrendingFormat"             FROM anon, authenticated;
REVOKE ALL ON TABLE "TrendingFormatNiche"        FROM anon, authenticated;
REVOKE ALL ON TABLE "TrendingFormatExampleVideo" FROM anon, authenticated;
REVOKE ALL ON TABLE "TrendVideo"                 FROM anon, authenticated;
REVOKE ALL ON TABLE "TrendVideoMetric"           FROM anon, authenticated;
REVOKE ALL ON TABLE "TrendAskQuery"              FROM anon, authenticated;
REVOKE ALL ON TABLE "Payment"                    FROM anon, authenticated;
REVOKE ALL ON TABLE "UnifiedVideo"               FROM anon, authenticated;
REVOKE ALL ON TABLE "UnifiedVideoLink"           FROM anon, authenticated;
REVOKE ALL ON TABLE "PlatformPostHash"           FROM anon, authenticated;
REVOKE ALL ON TABLE "MatchExclusion"             FROM anon, authenticated;
REVOKE ALL ON TABLE "DebugRequest"               FROM anon, authenticated;
REVOKE ALL ON TABLE "CampaignMessaging"          FROM anon, authenticated;
REVOKE ALL ON TABLE "DriveWatchFolder"           FROM anon, authenticated;
REVOKE ALL ON TABLE "ApprovalRecord"             FROM anon, authenticated;
REVOKE ALL ON TABLE "Feedback"                   FROM anon, authenticated;
REVOKE ALL ON TABLE "BrandMembership"            FROM anon, authenticated;
REVOKE ALL ON TABLE "BrandTeamMember"            FROM anon, authenticated;
REVOKE ALL ON TABLE "PayCycle"                   FROM anon, authenticated;
REVOKE ALL ON TABLE "PayCycleEntry"              FROM anon, authenticated;
REVOKE ALL ON TABLE "CampaignDocument"           FROM anon, authenticated;
REVOKE ALL ON TABLE "PostComment"                FROM anon, authenticated;
REVOKE ALL ON TABLE "BrandInvite"                FROM anon, authenticated;
REVOKE ALL ON TABLE "Notification"               FROM anon, authenticated;
REVOKE ALL ON TABLE "PaymentIntegration"         FROM anon, authenticated;
REVOKE ALL ON TABLE "CreatorPayoutInfo"          FROM anon, authenticated;
REVOKE ALL ON TABLE "PaymentTransaction"         FROM anon, authenticated;
REVOKE ALL ON TABLE "Portfolio"                  FROM anon, authenticated;
REVOKE ALL ON TABLE "PortfolioAsset"             FROM anon, authenticated;
REVOKE ALL ON TABLE "PortfolioBrand"             FROM anon, authenticated;
REVOKE ALL ON TABLE "PortfolioSettings"          FROM anon, authenticated;
REVOKE ALL ON TABLE "PortfolioMagicLink"         FROM anon, authenticated;
REVOKE ALL ON TABLE "PortfolioJob"               FROM anon, authenticated;
REVOKE ALL ON TABLE "PortfolioJobLog"            FROM anon, authenticated;
REVOKE ALL ON TABLE "PaymentMethod"              FROM anon, authenticated;

COMMIT;
