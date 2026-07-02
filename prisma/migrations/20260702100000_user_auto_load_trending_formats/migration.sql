-- Per-user opt-out for the ULTRA "auto-load trending formats" feature: the
-- daily script-drop / auto-load-formats worker drops trending formats into
-- the creator's planner automatically. Default TRUE (auto-load ON) so Ultra
-- creators get the drops without any action; creators opt out in /settings
-- and the worker skips users with this false.
ALTER TABLE "User" ADD COLUMN "autoLoadTrendingFormats" BOOLEAN NOT NULL DEFAULT true;
