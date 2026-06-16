-- perf(inspiration): soft-retire age-out for PublicCreatorVideo
--
-- Reduces the popular-creator scraping burn on the Instagram looter2 daily
-- budget. After a creator's INITIAL full backfill, subsequent daily-syncs
-- retain only the last 7 days of videos: rows posted outside that window are
-- stamped `retiredAt` and the metric-refresh worker (which filters
-- `retiredAt IS NULL`) stops re-polling them. Soft-retire (not hard-delete)
-- so a row referenced elsewhere (e.g. a ScheduledPost.referenceVideoId of type
-- PUBLIC_CREATOR_VIDEO that a user is recreating) is never destroyed.
--
-- Additive + nullable + drift-safe (IF NOT EXISTS) — roll-forward only.
-- Default NULL means every existing row is "active" (in the refresh set),
-- preserving today's behavior exactly until the next sync ages rows out.

ALTER TABLE "PublicCreatorVideo" ADD COLUMN IF NOT EXISTS "retiredAt" TIMESTAMP(3);

-- Age-out window scan: this creator's active rows older than the retention
-- cutoff (`creatorId`, `retiredAt IS NULL`, `postedAt < cutoff`).
CREATE INDEX IF NOT EXISTS "PublicCreatorVideo_creatorId_retiredAt_postedAt_idx"
  ON "PublicCreatorVideo" ("creatorId", "retiredAt", "postedAt");
