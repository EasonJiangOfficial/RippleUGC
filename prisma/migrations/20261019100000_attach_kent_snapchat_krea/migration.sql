-- Owner, 2026-10-18: "implament this stuff for boosted" (Swello: "Snapchat accounts now
-- come back from GET /v1/creators ... Right now that's @kenthustles").
-- Kent (Swello creator 42) backs two Boosted deals, so the account sync never auto-imports
-- his Snapchat (shared_creator). This writes exactly what Admin > Boosted accounts writes
-- for a Snapchat handle "kenthustles" on the Krea deal (adminAttachPartnerHandle): one
-- PARTNER handle row and its admin attribution. The next Swello account-sync tick
-- (auto-link) adopts it onto Swello account 747. Nothing is posted: a post must still
-- pick this account. A no-op if the deal is gone, archived or not Boosted, if it already
-- has a live Snapchat account, or if this handle is on any other deal.
INSERT INTO "ConnectedAccount" ("id", "userId", "platform", "platformUserId", "username", "accessToken", "provider", "providerAccountId", "campaignId", "createdAt", "updatedAt")
SELECT 'cmsnapkenthustleskrea0001', c."userId", 'SNAPCHAT', 'partner:kenthustles', 'kenthustles', '', 'PARTNER', NULL, c."id", now(), now()
FROM "Campaign" c
WHERE c."id" = 'cmurrtr6x03jdme0627u7otba'
  AND c."fulfilment" = 'BOOSTED'
  AND c."archivedAt" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "ConnectedAccount" x WHERE x."campaignId" = c."id" AND x."platform" = 'SNAPCHAT' AND x."disconnectedAt" IS NULL)
  AND NOT EXISTS (SELECT 1 FROM "ConnectedAccount" y WHERE y."platform" = 'SNAPCHAT' AND y."platformUserId" = 'partner:kenthustles')
ON CONFLICT DO NOTHING;

INSERT INTO "AdminAccountConnection" ("id", "connectedAccountId", "campaignId", "creatorUserId", "connectedByAdminId", "connectedAt", "note")
SELECT 'cmsnapkenthustleskreaadm1', a."id", a."campaignId", a."userId", u."id", now(), 'Attached by migration on the owner''s instruction (Swello Snapchat launch, 2026-10-18).'
FROM "ConnectedAccount" a
JOIN "User" u ON u."id" = 'cmn3jgrxd0000wfow0hkv8m7e'
WHERE a."id" = 'cmsnapkenthustleskrea0001'
ON CONFLICT DO NOTHING;
