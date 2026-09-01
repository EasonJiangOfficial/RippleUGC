-- Per-USER dismissal of the advisory "TikTok and YouTube posts may fail" notice.
-- Additive and defaulted, exactly like the two banner columns beside it: no
-- backfill, no existing row changes behaviour.
ALTER TABLE "User" ADD COLUMN "platformDegradedBannerDismissed" BOOLEAN NOT NULL DEFAULT false;
