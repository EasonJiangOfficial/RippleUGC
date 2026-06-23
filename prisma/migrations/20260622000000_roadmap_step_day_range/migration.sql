-- Day ranges for roadmap steps.
-- `dueDayOffset` remains the END of the window (the deadline; drives overdue).
-- `startDayOffset` is the optional START of the window: NULL = a single-day step
-- (start = dueDayOffset). When set, the step renders as a range, e.g. "Days 1–3".
-- Nullable + no default → additive and back-compatible (existing rows = single day).
ALTER TABLE "RoadmapStep" ADD COLUMN "startDayOffset" INTEGER;

-- Defense-in-depth: the API already validates start <= end and canonicalizes a
-- single day to NULL, but enforce the window invariant at the DB so that a
-- concurrent partial PATCH (start-only racing end-only) or any direct write can
-- NEVER persist an inverted/zero-width window. NULL start = single-day step.
ALTER TABLE "RoadmapStep"
  ADD CONSTRAINT "RoadmapStep_day_window_valid"
  CHECK ("startDayOffset" IS NULL OR "startDayOffset" < "dueDayOffset");
