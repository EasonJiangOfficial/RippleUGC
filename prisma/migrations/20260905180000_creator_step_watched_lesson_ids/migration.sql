-- Per-lesson watch state for a roadmap step that carries MORE THAN ONE lesson.
--
-- Owner, 2026-09-05, on the "Set up your UGC deal" row: *"this is boosted vs
-- normal posting video theres another video on how to set up ugc deals thats
-- what I was thinking to have, but you can have both videos here"*.
--
-- ADDITIVE, with a default, and deliberately NOT backfilled: an existing row
-- keeps its `videoWatchedAt`, and the builder reads a set `videoWatchedAt`
-- beside an EMPTY array as "every lesson on this step is watched". So a creator
-- who finished a step's video before this column existed is never asked to
-- watch it again.
ALTER TABLE "CreatorOnboardingStepProgress"
  ADD COLUMN "watchedLessonIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
