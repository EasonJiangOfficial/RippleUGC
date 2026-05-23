-- Add reference-video link fields to ScheduledPost — the planner's optional
-- pointer to an inspiration video (TrendVideo or PublicCreatorVideo) the
-- user is recreating. Fully additive:
--   * new ReferenceVideoType enum (created only if absent)
--   * three nullable columns on ScheduledPost
--   * composite index on (referenceVideoType, referenceVideoId) for
--     reverse-lookups ("which posts reference this trend video?")
-- No foreign keys: the reference is intentionally loose so an
-- inspiration-video deletion doesn't cascade into ScheduledPost. The
-- snapshot JSON keeps the planner card renderable after the source row
-- is gone.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ReferenceVideoType') THEN
    CREATE TYPE "ReferenceVideoType" AS ENUM ('TREND_VIDEO', 'PUBLIC_CREATOR_VIDEO');
  END IF;
END
$$;

ALTER TABLE "ScheduledPost"
  ADD COLUMN IF NOT EXISTS "referenceVideoType" "ReferenceVideoType",
  ADD COLUMN IF NOT EXISTS "referenceVideoId" TEXT,
  ADD COLUMN IF NOT EXISTS "referenceVideoSnapshot" JSONB;

CREATE INDEX IF NOT EXISTS "ScheduledPost_referenceVideoType_referenceVideoId_idx"
  ON "ScheduledPost"("referenceVideoType", "referenceVideoId");
