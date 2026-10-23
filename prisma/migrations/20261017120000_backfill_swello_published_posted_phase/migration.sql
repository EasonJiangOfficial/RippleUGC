-- Owner, 2026-10-17: "Once a post has gone up move the post to posted status
-- but dont force to be there, if the user tries to move it out that should be
-- allowed also on the slideout when you click on a post row".
--
-- The Swello status sync marked Boosted posts PUBLISHED without moving the
-- planner phase (the native paths always moved it to POSTED). Code now moves it
-- on the transition (lib/planner/publish-creative-phase.ts). This moves the
-- ones already published, and ONLY those the creator has not touched since:
-- the row's last write is the status sync's first "posted" observation (the
-- same transaction stamps SwelloOperation.remoteObservedAt and the post). A row
-- written later (a creator's phase move, a reorder) is left alone.
--
-- Read-only production measurement, 2026-10-17 ~05:12 UTC: 11 Swello posts
-- PUBLISHED and not POSTED (all NOT_STARTED, every one with updatedAt equal to
-- its last posted observation); 0 native PUBLISHED posts not POSTED.
--
-- Data only, idempotent (a second run matches nothing: the rows are POSTED).
-- Raw SQL does not bump "updatedAt" (@updatedAt is client-side).
UPDATE "ScheduledPost" p
SET "creativePhase" = 'POSTED'
WHERE p."status" = 'PUBLISHED'
  AND p."publishTransport" = 'SWELLO'
  AND p."creativePhase" <> 'POSTED'
  AND p."updatedAt" <= (
    SELECT MAX(o."remoteObservedAt")
    FROM "SwelloOperation" o
    WHERE o."scheduledPostId" = p."id"
      AND o."action" = 'SCHEDULE'
      AND o."remoteStatus" = 'posted'
  ) + INTERVAL '5 seconds';
