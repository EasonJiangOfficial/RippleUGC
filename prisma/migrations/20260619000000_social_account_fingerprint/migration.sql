-- Anti-trial-recycle fingerprint: the FIRST RippleUGC user to connect a given
-- social account (platform + platformUserId). `firstUserId` is a bare id (no FK)
-- on purpose so the row SURVIVES account deletion — deleting the account must
-- not reset the record. See lib/connected-account/trial-fingerprint.ts.
CREATE TABLE "SocialAccountFingerprint" (
    "id" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "platformUserId" TEXT NOT NULL,
    "firstUserId" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SocialAccountFingerprint_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SocialAccountFingerprint_platform_platformUserId_key" ON "SocialAccountFingerprint"("platform", "platformUserId");
CREATE INDEX "SocialAccountFingerprint_firstUserId_idx" ON "SocialAccountFingerprint"("firstUserId");

-- Backfill from existing connections so current users are protected immediately:
-- one row per (platform, platformUserId), attributed to the EARLIEST-connected
-- owner. Reuses the ConnectedAccount id (a cuid, unique) as the fingerprint id.
INSERT INTO "SocialAccountFingerprint" ("id", "platform", "platformUserId", "firstUserId", "firstSeenAt")
SELECT DISTINCT ON ("platform", "platformUserId")
  "id", "platform", "platformUserId", "userId", "createdAt"
FROM "ConnectedAccount"
WHERE "platformUserId" IS NOT NULL AND "platformUserId" <> ''
ORDER BY "platform", "platformUserId", "createdAt" ASC;
