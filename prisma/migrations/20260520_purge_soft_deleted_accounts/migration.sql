-- Hard delete all previously soft-deleted accounts and their cascaded data.
-- Cascades handle PostTarget, PlatformPost, AccountSnapshot, UnifiedVideoLink.
DELETE FROM "ConnectedAccount" WHERE "disconnectedAt" IS NOT NULL;

-- Clean orphan UnifiedVideo rows with no remaining links.
DELETE FROM "UnifiedVideo"
WHERE id NOT IN (SELECT DISTINCT "unifiedVideoId" FROM "UnifiedVideoLink");

-- Clean orphan ScheduledPost rows with no remaining targets.
DELETE FROM "ScheduledPost"
WHERE id NOT IN (SELECT DISTINCT "scheduledPostId" FROM "PostTarget");
