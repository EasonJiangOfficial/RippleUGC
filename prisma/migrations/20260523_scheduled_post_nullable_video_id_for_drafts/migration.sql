-- Make ScheduledPost.videoId nullable to support DRAFT posts created from
-- the planner's "+ Add" rows BEFORE a video is picked. Fully additive:
--
--   * No data changes — every existing row already has a non-null videoId
--     (it was non-null at insert time) and DROP NOT NULL preserves those
--     values. New draft inserts may now write NULL.
--   * No FK changes — the underlying FK (videoId -> Video.id) already
--     existed; we keep it intact. PostgreSQL FKs on nullable columns
--     are honored only when the column is non-null, so a NULL draft
--     row simply skips FK enforcement.
--   * No index changes — the existing index on (videoId) continues to
--     work; NULLs are simply not indexed for FK joins.
--
-- The publish worker is gated on the BullMQ `publishJobId` (only set by
-- POST /api/posts after a real video is attached), so a NULL-videoId draft
-- never reaches the publish path. POST /api/posts validation still
-- requires a non-null videoId on the user-facing schedule path; only
-- POST /api/posts/draft creates rows with videoId = NULL.

ALTER TABLE "ScheduledPost" ALTER COLUMN "videoId" DROP NOT NULL;
