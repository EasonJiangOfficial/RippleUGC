-- Community "Inspo channel" (handoffs/2026-10-22-community-discord-inspo-channel.md):
-- a community links its own Discord channel, and Ripple's daily inspo drops
-- are posted there too. The link is the org's DiscordTrendingFeedConfig row.
--
-- ADDITIVE. One nullable column, one unique index. No row is touched, no
-- column or index is dropped, nothing becomes NOT NULL.
--
-- 1. blockedCode: the HTTP status that set blockedAt (401 = token rejected;
--    403/404 = Discord refused a post into an org feed's channel). The
--    leader's status chip reads it. No backfill: a NULL code reads as the
--    old 401 meaning.
ALTER TABLE "DiscordTrendingFeedConfig" ADD COLUMN IF NOT EXISTS "blockedCode" INTEGER;

-- 2. ONE feed per org. It was app-level findFirst only, so two racing first
--    saves could create two feeds for one org.
--
--    NULLs stay DISTINCT (Postgres default, deliberately NOT `NULLS NOT
--    DISTINCT`): Ripple's own feed has brandId NULL.
--
--    Re-check before deploy, in any environment:
--      SELECT "brandId", count(*) FROM "DiscordTrendingFeedConfig"
--       WHERE "brandId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
--    A non-zero answer must be resolved by hand (keep the org's live feed,
--    delete the other) BEFORE this runs. It fails on apply otherwise, which is
--    the safe direction: a failed migration beats silently picking a winner.
--
--    The plain DiscordTrendingFeedConfig_brandId_idx is kept so this stays
--    strictly additive.
CREATE UNIQUE INDEX IF NOT EXISTS "DiscordTrendingFeedConfig_brandId_key"
  ON "DiscordTrendingFeedConfig"("brandId");
