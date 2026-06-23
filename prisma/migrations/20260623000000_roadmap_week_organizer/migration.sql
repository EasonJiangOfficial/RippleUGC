-- Week organizer: weeks become the primary organizer; the day offsets become
-- WITHIN-week (0-indexed, 0–6), reset each week. The ABSOLUTE offset from join
-- is derived as (week-1)*7 + dayWithinWeek, so existing due dates are PRESERVED.

-- 1. Add the week column (1-indexed primary organizer).
ALTER TABLE "RoadmapStep" ADD COLUMN "week" INTEGER NOT NULL DEFAULT 1;

-- 2. Backfill: derive the week from the old ABSOLUTE dueDayOffset, then convert
--    the day fields to within-week. (week-1)*7 + (old % 7) == old, so the due
--    date is unchanged. A range that straddled a week boundary collapses into
--    its END week (start clamped; if it would be >= end, drop to a single day).
UPDATE "RoadmapStep" SET
  "startDayOffset" = CASE
    WHEN "startDayOffset" IS NULL THEN NULL
    WHEN GREATEST(0, "startDayOffset" - (FLOOR("dueDayOffset" / 7) * 7)) < ("dueDayOffset" % 7)
      THEN GREATEST(0, "startDayOffset" - (FLOOR("dueDayOffset" / 7) * 7))
    ELSE NULL
  END,
  "week" = FLOOR("dueDayOffset" / 7) + 1,
  "dueDayOffset" = "dueDayOffset" % 7;

-- 3. Replace the day-window CHECK with the within-week invariant.
ALTER TABLE "RoadmapStep" DROP CONSTRAINT IF EXISTS "RoadmapStep_day_window_valid";
ALTER TABLE "RoadmapStep"
  ADD CONSTRAINT "RoadmapStep_day_window_valid"
  CHECK (
    "week" >= 1
    AND "dueDayOffset" BETWEEN 0 AND 6
    AND ("startDayOffset" IS NULL OR ("startDayOffset" >= 0 AND "startDayOffset" < "dueDayOffset"))
  );

-- 4. Optional week titles. A missing row ⇒ "Week N".
CREATE TABLE "RoadmapWeek" (
  "id"         TEXT NOT NULL,
  "roadmapId"  TEXT NOT NULL,
  "weekNumber" INTEGER NOT NULL,
  "title"      TEXT,
  CONSTRAINT "RoadmapWeek_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RoadmapWeek_roadmapId_weekNumber_key" ON "RoadmapWeek"("roadmapId", "weekNumber");
CREATE INDEX "RoadmapWeek_roadmapId_idx" ON "RoadmapWeek"("roadmapId");
ALTER TABLE "RoadmapWeek"
  ADD CONSTRAINT "RoadmapWeek_roadmapId_fkey"
  FOREIGN KEY ("roadmapId") REFERENCES "Roadmap"("id") ON DELETE CASCADE ON UPDATE CASCADE;
