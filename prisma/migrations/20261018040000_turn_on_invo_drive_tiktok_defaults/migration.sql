-- Owner, 2026-10-17: "turn on the TikTok account with defaults".
-- Kent's Invo Boosted Drive folder posts to Instagram and YouTube only; its
-- TikTok account fell out of the folder. Boosted TikTok sends only with the
-- account's own posting defaults (schedule-snapshot.ts), so this writes the
-- same state the folder settings save writes when that toggle is on: add the
-- deal's one live, schedulable PARTNER TikTok account and set
-- swelloUseAccountDefaults = true. Future imports only; no post is touched.
-- A no-op wherever this folder or account is absent, or already changed.
UPDATE "DriveWatchFolder" f
SET "postToAccountIds" = array_append(f."postToAccountIds", a.id),
    "swelloUseAccountDefaults" = true,
    "updatedAt" = now()
FROM "ConnectedAccount" a
JOIN "Campaign" c ON c.id = a."campaignId"
JOIN "SwelloAccountMapping" m ON m."connectedAccountId" = a.id
JOIN "SwelloCreatorMapping" cm ON cm.id = m."creatorMappingId"
WHERE f.id = 'cmuszsj440001lb04pevnnm1k'
  AND f."isActive" = true
  AND f."swelloUseAccountDefaults" = false
  AND f."tiktokSoundUrl" IS NULL
  AND f."tiktokIsBrandOrganic" IS NOT TRUE
  AND f."tiktokIsBrandedContent" IS NOT TRUE
  AND (f."premiumRail" IS NULL OR f."premiumRail" = true)
  AND NOT (a.id = ANY (f."postToAccountIds"))
  AND a."campaignId" = f."campaignId"
  AND a."userId" = f."userId"
  AND a.platform = 'TIKTOK'
  AND a.provider = 'PARTNER'
  AND a."disconnectedAt" IS NULL
  AND c."userId" = f."userId"
  AND c.fulfilment = 'BOOSTED'
  AND c."archivedAt" IS NULL
  AND m.platform = 'TIKTOK'
  AND m.schedulable = true
  AND cm."revokedAt" IS NULL
  AND cm."creatorUserId" = f."userId"
  AND cm."campaignId" = f."campaignId"
  AND (SELECT count(*) FROM "ConnectedAccount" x
       WHERE x."campaignId" = f."campaignId" AND x.platform = 'TIKTOK'
         AND x.provider = 'PARTNER' AND x."disconnectedAt" IS NULL) = 1;
