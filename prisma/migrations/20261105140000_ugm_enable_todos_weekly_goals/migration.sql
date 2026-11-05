-- Owner 2026-11-05: "do 1 for goals" — turn on To-dos & Weekly goals for the
-- User Generated Motion community (Settings → Features). One row, idempotent.
UPDATE "User"
SET "todosAndWeeklyGoalsEnabled" = true
WHERE "id" = 'cmqed5js40000jw04xaeaglus'
  AND "orgType" = 'COMMUNITY'
  AND "todosAndWeeklyGoalsEnabled" = false;
