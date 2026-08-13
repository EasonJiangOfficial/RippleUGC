-- Leader/coach roadmap check-off (owner: "on the team side I should be able
-- to check off items on my end for my creators aswell") makes self- vs
-- coach-completion possible for the first time, and RoadmapStepProgress had
-- no way to tell them apart — a coaching product where that difference is
-- the whole point.
--
-- NULLABLE, no backfill needed: every existing row was necessarily
-- self-completed (there was no other way to write one), so NULL ("the
-- member did it themselves") is the correct value for 100% of current rows
-- with no data to compute.
--
-- No FK to "User" — RoadmapStepProgress.userId (the member) already has none,
-- by deliberate convention (see the model's doc comment); this column
-- follows the same non-relational style.
ALTER TABLE "RoadmapStepProgress"
  ADD COLUMN "completedByUserId" TEXT;
