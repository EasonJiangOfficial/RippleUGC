-- "Drive fills your plan": provenance marker set when the Drive watch-folder
-- ingest fills an existing planned (videoless) ScheduledPost instead of
-- creating a new row. Powers the planner's "Filled from Drive" marker.
-- Additive + nullable + drift-safe (IF NOT EXISTS) -- roll-forward only.

ALTER TABLE "ScheduledPost" ADD COLUMN IF NOT EXISTS "filledFromDriveAt" TIMESTAMP(3);
