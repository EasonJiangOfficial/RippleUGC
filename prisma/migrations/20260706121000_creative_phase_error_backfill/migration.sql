-- Partial publishes should not sit in the Posted section.
UPDATE "ScheduledPost"
SET "creativePhase" = 'ERROR'::"CreativePhase"
WHERE "status" = 'PARTIALLY_PUBLISHED';
