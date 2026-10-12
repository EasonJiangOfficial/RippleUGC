ALTER TABLE "Campaign" ADD COLUMN "boostedFacebookCrosspost" BOOLEAN NOT NULL DEFAULT true;

-- Existing boosted UGC deals keep today's effective behaviour: on only where an admin already turned it on.
UPDATE "Campaign" c SET "boostedFacebookCrosspost" = false
WHERE c."fulfilment" = 'BOOSTED' AND NOT EXISTS (
  SELECT 1 FROM "ConnectedAccount" a WHERE a."campaignId" = c."id" AND a."platform" = 'INSTAGRAM'
    AND a."provider" = 'PARTNER' AND a."disconnectedAt" IS NULL AND a."boostedFacebookCrosspost" = true);
