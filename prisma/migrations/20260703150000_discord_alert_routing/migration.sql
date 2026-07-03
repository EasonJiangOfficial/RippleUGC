-- Discord alert routing config on the org's messaging connection (Phase 1).
--
-- Holds the schema lane for the Alerts-page routing work:
--   - winsChannelId / winsChannelName: the optional "Wins" celebration channel
--     the brand picks next to its Discord connection.
--   - alertRouting: the per-alert-type routing matrix Phase 2 (auto-routing)
--     will read — { "<alertType>": { autoPing: boolean, target: "wins" |
--     "creators" | "<channelId>" } }. Null now; Phase 2 populates it.
--
-- CampaignMessaging is already RLS-locked (see
-- 20260609110000_enable_rls_all_public_tables) — RLS is table-level, so the new
-- columns inherit the existing policies. No RLS changes here.
--
-- Additive + nullable + drift-safe (IF NOT EXISTS) — roll-forward only. Existing
-- connections keep today's behaviour (all null) until the brand configures
-- routing on the Alerts page. MONEY-FREE: routing carries alert content only.

ALTER TABLE "CampaignMessaging" ADD COLUMN IF NOT EXISTS "winsChannelId" TEXT;
ALTER TABLE "CampaignMessaging" ADD COLUMN IF NOT EXISTS "winsChannelName" TEXT;
ALTER TABLE "CampaignMessaging" ADD COLUMN IF NOT EXISTS "alertRouting" JSONB;
