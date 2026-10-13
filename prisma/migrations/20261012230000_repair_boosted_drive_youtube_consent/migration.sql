-- Data repair, 2026-10-12. Boosted Drive posts were seeded with a NATIVE
-- YouTube target (category '24', no Swello consent), which the Swello snapshot
-- refuses, so every one of them would fail at its posting time. The Drive seed
-- is fixed in code (lib/drive/target-seeds.ts: a boosted, public, not-made-for-
-- kids folder seeds Swello consent and lets the title follow the caption).
-- This gives the already-imported, not-yet-sent posts the same consent.
--
-- Scope (measured read-only 2026-10-12 23:07 UTC: 16 targets on 16 posts, the
-- first at 2026-10-14 14:00 UTC): a SCHEDULED boosted Drive post that Swello
-- has not been asked about yet (no SwelloOperation, no job, no handoff), whose
-- YouTube target is public, not made for kids, unsent, and has no consent.
-- Idempotent: a second run matches nothing.
--
-- ⚠️ ORDER: ship only once the authorization-time Facebook stamp is live on
-- the Railway worker, or these posts authorize Instagram-only.
UPDATE "PostTarget" t
SET "swelloUseAccountDefaults" = true
FROM "ScheduledPost" p, "ConnectedAccount" a, "Video" v
WHERE p.id = t."scheduledPostId"
  AND a.id = t."connectedAccountId"
  AND v.id = p."videoId"
  AND a.platform = 'YOUTUBE'
  AND t."swelloUseAccountDefaults" IS NULL
  AND t."youtubePrivacy" = 'public'
  AND t."youtubeMadeForKids" = false
  AND t.status = 'SCHEDULED'
  AND t."providerPostId" IS NULL
  AND t."platformPostId" IS NULL
  AND t."publishedAt" IS NULL
  AND p."premiumRail" = true
  AND p.status = 'SCHEDULED'
  AND p."publishTransport" = 'SWELLO_PENDING'
  AND p."publishJobId" IS NULL
  AND p."publishHandoff" IS NULL
  AND v."driveFileId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "SwelloOperation" o WHERE o."scheduledPostId" = p.id);
