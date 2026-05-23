-- Add CreativePhase enum + creativePhase column on ScheduledPost and migrate
-- data from the legacy nullable `pipelineStage` String column.
--
-- The planner now groups posts by `creativePhase` (creative-production
-- workflow). The existing `PostStatus` column is kept verbatim — it still
-- drives the worker publishing pipeline. The worker writes `POSTED` to
-- `creativePhase` in the same transaction as setting status=PUBLISHED so
-- the planner stays in sync without a manual click.
--
-- Backfill rules (priority order — codex pre-design + pass-3 review):
--   1. If legacy `pipelineStage` is a recognised enum string -> use it.
--   2. Else if publishing status is PUBLISHED / PARTIALLY_PUBLISHED -> POSTED
--      (mirrors the worker auto-sync rule for legacy published rows).
--   3. Else for unset `pipelineStage`, derive from status to preserve the
--      old visible placement creators were used to (codex pass-3 P2):
--        PUBLISHING                -> POSTED   (mid-publish counts as posted)
--        PENDING_APPROVAL          -> FEEDBACK (awaiting review = feedback)
--        SCHEDULED / FAILED        -> FILMING  (still being worked on)
--   4. Else -> NOT_STARTED (the default — CANCELLED / REJECTED land here).
--
-- Dropping the legacy String column happens AFTER the backfill so we never
-- have a window where data is missing.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'CreativePhase') THEN
    CREATE TYPE "CreativePhase" AS ENUM (
      'NOT_STARTED', 'FILMING', 'EDITING', 'FEEDBACK', 'POSTED'
    );
  END IF;
END
$$;

-- Add the column with default so all existing rows get a non-null value.
ALTER TABLE "ScheduledPost"
  ADD COLUMN IF NOT EXISTS "creativePhase" "CreativePhase" NOT NULL DEFAULT 'NOT_STARTED';

-- Backfill in CASE order described above. Wrap in a DO block so this is
-- a no-op if `pipelineStage` doesn't exist (e.g. fresh prod DB).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'ScheduledPost' AND column_name = 'pipelineStage'
  ) THEN
    UPDATE "ScheduledPost"
      SET "creativePhase" = CASE
        WHEN "pipelineStage" IN ('NOT_STARTED', 'FILMING', 'EDITING', 'FEEDBACK', 'POSTED')
          THEN "pipelineStage"::"CreativePhase"
        WHEN "status" IN ('PUBLISHED', 'PARTIALLY_PUBLISHED', 'PUBLISHING')
          THEN 'POSTED'::"CreativePhase"
        WHEN "status" = 'PENDING_APPROVAL'
          THEN 'FEEDBACK'::"CreativePhase"
        WHEN "status" IN ('SCHEDULED', 'FAILED')
          THEN 'FILMING'::"CreativePhase"
        ELSE 'NOT_STARTED'::"CreativePhase"
      END;
  ELSE
    -- pipelineStage column missing — backfill from status only.
    UPDATE "ScheduledPost"
      SET "creativePhase" = 'POSTED'::"CreativePhase"
      WHERE "status" IN ('PUBLISHED', 'PARTIALLY_PUBLISHED')
        AND "creativePhase" = 'NOT_STARTED';
  END IF;
END
$$;

-- Drop the legacy column now that the data has been moved.
ALTER TABLE "ScheduledPost"
  DROP COLUMN IF EXISTS "pipelineStage";

-- Index for the planner's grouping queries.
CREATE INDEX IF NOT EXISTS "ScheduledPost_creativePhase_idx"
  ON "ScheduledPost"("creativePhase");
