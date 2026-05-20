-- Add ScheduledPost.manualPostUrls — JSON map of platform → live post URL
-- supplied by the user when they manually flip stage to POSTED. The sync
-- worker uses these to attach the live posts via Post for Me for metrics.
ALTER TABLE "ScheduledPost"
ADD COLUMN IF NOT EXISTS "manualPostUrls" JSONB;
