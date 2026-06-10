-- Post view-milestone congrats emails: persist the highest milestone tier
-- (5000/10000/50000/100000/500000/1000000) already emailed to the creator for
-- this post. null = never congratulated. The cron emails only the HIGHEST
-- newly-crossed tier per run; the EmailOutbox messageKey is the second
-- idempotency layer.
-- Additive + nullable + drift-safe (IF NOT EXISTS) — roll-forward only.

ALTER TABLE "PlatformPost" ADD COLUMN IF NOT EXISTS "milestoneEmailedViews" INTEGER;
