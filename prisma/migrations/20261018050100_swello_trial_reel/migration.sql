-- Swello Instagram trial reels on Boosted posting. Three nullable columns, no
-- default and no backfill: null is unknown (eligibility) or not consent (choice).
ALTER TABLE "SwelloAccountMapping" ADD COLUMN IF NOT EXISTS "trialReelEligible" BOOLEAN;
ALTER TABLE "PostTarget" ADD COLUMN IF NOT EXISTS "swelloTrialReel" BOOLEAN;
ALTER TABLE "DriveWatchFolder" ADD COLUMN IF NOT EXISTS "swelloTrialReel" BOOLEAN;
