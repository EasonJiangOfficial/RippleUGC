-- The dismissal flag for the "reconnect YouTube onto Ripple's own daily limit"
-- prompt (components/YouTubeDirectReconnectBanner.tsx). Its own column, not a
-- reuse of another banner's flag. Presentation only. Additive, defaulted, no
-- backfill, IF NOT EXISTS so a replay in any order succeeds.

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "youtubeDirectBannerDismissed" BOOLEAN NOT NULL DEFAULT false;
