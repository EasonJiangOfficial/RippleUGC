-- Owner 2026-11-07: ping the student's channel at the start of a goal, halfway, and a day before.
-- Additive: three nullable timestamps, no backfill, no index.
ALTER TABLE "WeeklyGoal" ADD COLUMN "startPingSentAt" TIMESTAMP(3);
ALTER TABLE "WeeklyGoal" ADD COLUMN "halfwayPingSentAt" TIMESTAMP(3);
ALTER TABLE "WeeklyGoal" ADD COLUMN "dayBeforePingSentAt" TIMESTAMP(3);
