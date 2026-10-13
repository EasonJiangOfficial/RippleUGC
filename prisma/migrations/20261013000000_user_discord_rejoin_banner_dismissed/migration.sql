-- The dismissal flag for the "rejoin the Ripple Discord" announcement
-- (components/DiscordRejoinBanner.tsx). Its own column, not a reuse of another
-- banner's flag. Presentation only. Additive, defaulted, no backfill,
-- IF NOT EXISTS so a replay in any order succeeds.

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "discordRejoinBannerDismissed" BOOLEAN NOT NULL DEFAULT false;
