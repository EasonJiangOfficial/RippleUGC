-- Day ranges for roadmap steps.
-- `dueDayOffset` remains the END of the window (the deadline; drives overdue).
-- `startDayOffset` is the optional START of the window: NULL = a single-day step
-- (start = dueDayOffset). When set, the step renders as a range, e.g. "Days 1–3".
-- Nullable + no default → additive and back-compatible (existing rows = single day).
ALTER TABLE "RoadmapStep" ADD COLUMN "startDayOffset" INTEGER;
