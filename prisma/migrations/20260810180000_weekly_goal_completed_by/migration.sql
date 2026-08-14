-- Leader weekly-goal check-off (owner: "I should be able to change the
-- completion status of all these weekly goals ... on the team side, not
-- only creator side") makes self- vs coach-completion possible for the
-- first time, and WeeklyGoal had no way to tell them apart — the same gap
-- RoadmapStepProgress.completedByUserId closed for roadmap steps
-- (feat/leader-roadmap-checkoff).
--
-- NULLABLE, no backfill needed: every existing row was necessarily
-- self-completed (there was no other way to write one), so NULL ("the
-- creator did it themselves") is the correct value for 100% of current rows
-- with no data to compute.
--
-- No FK to "User" — WeeklyGoal.creatorId/brandId already have none, by
-- deliberate convention (see the model's doc comment); this column follows
-- the same non-relational style.
ALTER TABLE "WeeklyGoal"
  ADD COLUMN "completedByUserId" TEXT;
