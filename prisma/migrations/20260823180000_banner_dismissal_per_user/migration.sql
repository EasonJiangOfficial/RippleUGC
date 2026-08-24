-- Per-USER (not per-browser) dismissal of the two dismissible app-shell banners.
-- Additive and defaulted, exactly like "joinDiscordDismissed": no backfill,
-- no existing row changes behaviour.
ALTER TABLE "User" ADD COLUMN "postingPausedBannerDismissed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "reconnectBannerDismissed" BOOLEAN NOT NULL DEFAULT false;
