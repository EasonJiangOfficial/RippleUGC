CREATE TABLE "SponsoredCampaignClick" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clickedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SponsoredCampaignClick_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SponsoredCampaignClick_campaignId_userId_idx" ON "SponsoredCampaignClick"("campaignId", "userId");
CREATE INDEX "SponsoredCampaignClick_userId_clickedAt_idx" ON "SponsoredCampaignClick"("userId", "clickedAt");

ALTER TABLE "SponsoredCampaignClick" ADD CONSTRAINT "SponsoredCampaignClick_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SponsoredCampaignClick" ADD CONSTRAINT "SponsoredCampaignClick_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
