-- ONE Discord guild belongs to at most ONE org.
--
-- SECURITY, not tidiness. CampaignMessaging.guildId carried a plain (non-unique)
-- index, so two orgs could hold a row for the same Discord server. That row is
-- read by lib/discord/commands/guild-org.ts (whose roster does a slash command
-- write to?), lib/community/discord-digest.ts and lib/alerts/discord-ping.ts
-- (which channel does this org post into?) — so a duplicate is a second tenant
-- with a live handle on somebody else's server. On the Ripple community guild
-- that is every creator's private support and editor channel.
--
-- The application-level proof lives in the two routes that write this column
-- (app/api/oauth/discord/callback binds only the guild Discord's OAuth grant
-- names; app/api/brand/messaging/discord/manual requires the caller's linked
-- Discord account to be the guild's owner_id). This index is what still holds
-- if either regresses, and the only thing that holds when two requests race.
-- Both routes translate the resulting P2002 (409 / ?discord=guild_taken).
--
-- ADDITIVE. No rows are touched, no column is dropped, nothing becomes NOT NULL.
--
-- NULLs stay DISTINCT (Postgres default — deliberately NOT `NULLS NOT
-- DISTINCT`): every SLACK connection and every never-connected brand holds
-- guildId NULL, and collapsing those would allow exactly one such row to exist
-- in the entire table.
--
-- Pre-checked for duplicates against the production clone (ripple_dev) before
-- writing this, and re-checkable in any environment before deploy with:
--   SELECT "guildId", count(*) FROM "CampaignMessaging"
--    WHERE "guildId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
-- Non-zero rows there must be resolved by hand (decide which org legitimately
-- owns the guild, disconnect the other) BEFORE this migration is applied — it
-- will fail on apply otherwise, which is the safe direction: a failed migration
-- beats silently picking a winner.
--
-- IF EXISTS / IF NOT EXISTS per this repo's migration convention: several
-- environments run migrations out of order against a database that already has
-- the index.

-- The unique index below serves the reverse guild -> org lookup just as well,
-- so keeping the old one too would be a second index maintained for nothing.
DROP INDEX IF EXISTS "CampaignMessaging_guildId_idx";

CREATE UNIQUE INDEX IF NOT EXISTS "CampaignMessaging_guildId_key"
  ON "CampaignMessaging"("guildId");
