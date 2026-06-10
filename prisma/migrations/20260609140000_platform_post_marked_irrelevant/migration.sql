-- "Mark Irrelevant" (brand-side lens): when markedIrrelevantAt is set, the
-- post is dropped from payouts AND every brand-side statistic. Stronger than
-- excludeFromEarnings (which only zeroes pay). null = relevant.
-- Additive + nullable + drift-safe (IF NOT EXISTS) — roll-forward only.

ALTER TABLE "PlatformPost" ADD COLUMN IF NOT EXISTS "markedIrrelevantAt" TIMESTAMP(3);
ALTER TABLE "PlatformPost" ADD COLUMN IF NOT EXISTS "markedIrrelevantBy" TEXT;
