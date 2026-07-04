-- Refresh system redesign (#177) — Phase 0 additive schema.
-- New tables only; InspirationSource and all existing refresh paths unchanged.
-- See docs/plans/refresh-system-redesign.md for migration plan.

CREATE TYPE "RefreshTargetKind" AS ENUM ('PUBLIC_CREATOR', 'CONNECTED_ACCOUNT');

CREATE TABLE "RefreshTarget" (
    "id" TEXT NOT NULL,
    "kind" "RefreshTargetKind" NOT NULL,
    "dedupKey" TEXT NOT NULL,
    "publicCreatorId" TEXT,
    "connectedAccountId" TEXT,
    "lastRefreshedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RefreshTarget_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RefreshTag" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RefreshTag_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RefreshTagOnTarget" (
    "tagId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefreshTagOnTarget_pkey" PRIMARY KEY ("tagId","targetId")
);

CREATE TABLE "CampaignRefreshLink" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "origin" "InspirationOrigin" NOT NULL DEFAULT 'CAMPAIGN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignRefreshLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RefreshTarget_dedupKey_key" ON "RefreshTarget"("dedupKey");
CREATE INDEX "RefreshTarget_kind_lastRefreshedAt_idx" ON "RefreshTarget"("kind", "lastRefreshedAt");
CREATE INDEX "RefreshTarget_publicCreatorId_idx" ON "RefreshTarget"("publicCreatorId");
CREATE INDEX "RefreshTarget_connectedAccountId_idx" ON "RefreshTarget"("connectedAccountId");

CREATE UNIQUE INDEX "RefreshTag_userId_name_key" ON "RefreshTag"("userId", "name");
CREATE INDEX "RefreshTag_userId_sortOrder_idx" ON "RefreshTag"("userId", "sortOrder");

CREATE INDEX "RefreshTagOnTarget_targetId_idx" ON "RefreshTagOnTarget"("targetId");

CREATE UNIQUE INDEX "CampaignRefreshLink_campaignId_targetId_key" ON "CampaignRefreshLink"("campaignId", "targetId");
CREATE INDEX "CampaignRefreshLink_targetId_idx" ON "CampaignRefreshLink"("targetId");

ALTER TABLE "RefreshTarget" ADD CONSTRAINT "RefreshTarget_publicCreatorId_fkey" FOREIGN KEY ("publicCreatorId") REFERENCES "PublicCreator"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RefreshTarget" ADD CONSTRAINT "RefreshTarget_connectedAccountId_fkey" FOREIGN KEY ("connectedAccountId") REFERENCES "ConnectedAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RefreshTag" ADD CONSTRAINT "RefreshTag_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RefreshTagOnTarget" ADD CONSTRAINT "RefreshTagOnTarget_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "RefreshTag"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RefreshTagOnTarget" ADD CONSTRAINT "RefreshTagOnTarget_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "RefreshTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CampaignRefreshLink" ADD CONSTRAINT "CampaignRefreshLink_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CampaignRefreshLink" ADD CONSTRAINT "CampaignRefreshLink_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "RefreshTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE;
