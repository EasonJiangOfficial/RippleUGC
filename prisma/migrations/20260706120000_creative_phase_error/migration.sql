-- Add ERROR creative phase for partial publish outcomes.
ALTER TYPE "CreativePhase" ADD VALUE IF NOT EXISTS 'ERROR';

-- Partial publishes should not sit in the Posted section.
UPDATE "ScheduledPost"
SET "creativePhase" = 'ERROR'::"CreativePhase"
WHERE "status" = 'PARTIALLY_PUBLISHED';
