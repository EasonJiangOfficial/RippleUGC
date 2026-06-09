-- Drive-watch Instagram Trial Reel default: folder-level igTrialReelType
-- applied to every auto-imported video's INSTAGRAM PostTargets (mirrors
-- PostTarget.igTrialReelType, added in 20260609120000_ig_trial_reel_type).
--   null = normal reels (all legacy folders); "manual" | "performance" =
--   publish each auto-imported reel as an IG Trial Reel.
-- Additive + nullable — no backfill, no data step (drift-safe IF NOT EXISTS).

ALTER TABLE "DriveWatchFolder" ADD COLUMN IF NOT EXISTS "igTrialReelType" TEXT;
