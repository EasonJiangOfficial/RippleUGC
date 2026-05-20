-- Add planner-only content-creation pipeline stage to ScheduledPost.
-- Independent of `status` (which the publish worker owns); users set
-- this manually from the Stages planner view dropdown.
-- Values: 'FILMING' | 'EDITING' | 'FEEDBACK' | 'POSTED' | NULL.

ALTER TABLE "ScheduledPost" ADD COLUMN "pipelineStage" TEXT;
