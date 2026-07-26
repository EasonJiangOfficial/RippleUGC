-- Drop the deprecated `RoadmapStep.lessonId` scalar FK (owner 2026-07-26, #71 PR 1/2).
--
-- Superseded by the `RoadmapStepLesson` join table (added in
-- 20260725000000_course_multiformat_roadmap_linking), which backfilled every
-- non-null value here and lets one step require MANY lessons. The app has read
-- only the join table since that migration; this column has been dead weight,
-- kept only for rollback safety until now.
--
-- Pre-flight (read-only, production, 2026-07-26): 0 rows have a non-null
-- "lessonId". The drop is lossless.
--
-- IF EXISTS on every statement makes this idempotent against a partially
-- applied or re-run migration. Order: FK constraint, then its index, then the
-- column itself.
ALTER TABLE "RoadmapStep" DROP CONSTRAINT IF EXISTS "RoadmapStep_lessonId_fkey";

DROP INDEX IF EXISTS "RoadmapStep_lessonId_idx";

ALTER TABLE "RoadmapStep" DROP COLUMN IF EXISTS "lessonId";
