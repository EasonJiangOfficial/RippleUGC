-- Backfill mediaType for PFM-synced PlatformPost rows.
--
-- PFM sync was previously upserting mediaType: null because PFM's feed
-- item shape doesn't expose a media-type field directly. But the matching
-- pipeline (lib/matching/hash.ts) filters by mediaType IN ('VIDEO',
-- 'REEL', 'REELS') before hashing — so every PFM row was silently
-- skipped, leaving cross-platform videos double-counted.
--
-- PFM only handles video posts. Set:
--   Instagram → REEL
--   TikTok    → VIDEO
--
-- Scoped to rows where the account uses POST_FOR_ME and mediaType is
-- currently NULL — won't touch direct-OAuth rows or already-typed PFM rows.

UPDATE "PlatformPost" pp
   SET "mediaType" = 'REEL'
  FROM "ConnectedAccount" ca
 WHERE pp."connectedAccountId" = ca.id
   AND ca."provider" = 'POST_FOR_ME'
   AND ca."platform" = 'INSTAGRAM'
   AND pp."mediaType" IS NULL;

UPDATE "PlatformPost" pp
   SET "mediaType" = 'VIDEO'
  FROM "ConnectedAccount" ca
 WHERE pp."connectedAccountId" = ca.id
   AND ca."provider" = 'POST_FOR_ME'
   AND ca."platform" = 'TIKTOK'
   AND pp."mediaType" IS NULL;
