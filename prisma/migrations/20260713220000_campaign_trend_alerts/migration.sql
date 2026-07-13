-- Campaign under-delivery / pace alerts for brand + community leaders.
CREATE TABLE "CampaignTrendAlert" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "alertType" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'WARN',
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "context" JSONB,
    "period" TEXT NOT NULL DEFAULT '7d',
    "readAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),
    "cooldownUntil" TIMESTAMP(3) NOT NULL,
    "lastTriggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignTrendAlert_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CampaignTrendAlert_brandId_campaignId_alertType_period_key" ON "CampaignTrendAlert"("brandId", "campaignId", "alertType", "period");
CREATE INDEX "CampaignTrendAlert_brandId_dismissedAt_readAt_idx" ON "CampaignTrendAlert"("brandId", "dismissedAt", "readAt");
CREATE INDEX "CampaignTrendAlert_brandId_lastTriggeredAt_idx" ON "CampaignTrendAlert"("brandId", "lastTriggeredAt" DESC);
CREATE INDEX "CampaignTrendAlert_campaignId_idx" ON "CampaignTrendAlert"("campaignId");

ALTER TABLE "CampaignTrendAlert" ADD CONSTRAINT "CampaignTrendAlert_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CampaignTrendAlert" ADD CONSTRAINT "CampaignTrendAlert_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
