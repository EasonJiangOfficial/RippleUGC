-- Scenarios audit P1-2: a multi-target publish where some targets succeed and
-- some fail previously marked the whole ScheduledPost FAILED — misleading the
-- creator (live posts look failed) and tempting a destructive retry/delete.
-- Add a PARTIALLY_PUBLISHED status so the UI can show per-target reality and
-- the user retries only the failed target via the existing retry-target flow.
--
-- Adding an enum value is metadata-only and safe. IF NOT EXISTS guards a
-- partially-applied run.
ALTER TYPE "PostStatus" ADD VALUE IF NOT EXISTS 'PARTIALLY_PUBLISHED';
