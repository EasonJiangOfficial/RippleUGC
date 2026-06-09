-- Instagram Trial Reels: per-target trial reel type for INSTAGRAM targets.
-- null = normal reel (all legacy rows); "manual" | "performance" = publish as
-- an IG Trial Reel (shown to non-followers first), graduated manually or
-- automatically by Instagram based on performance.
-- Additive + nullable — no backfill, no data step (drift-safe IF NOT EXISTS).

ALTER TABLE "PostTarget" ADD COLUMN IF NOT EXISTS "igTrialReelType" TEXT;
