-- Campaign overhaul Phase 0: admin-managed campaigns + open-join + niche + grouping.
-- Additive only — no data migration (grouping re-points brandId at runtime).
ALTER TABLE "Campaign" ADD COLUMN "logo" TEXT;
ALTER TABLE "Campaign" ADD COLUMN "isJoinable" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Campaign" ADD COLUMN "masterCampaignId" TEXT;
ALTER TABLE "Campaign" ADD COLUMN "nicheId" TEXT;

ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_nicheId_fkey"
  FOREIGN KEY ("nicheId") REFERENCES "Niche"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "Campaign_brandId_isJoinable_idx" ON "Campaign"("brandId", "isJoinable");
CREATE INDEX "Campaign_masterCampaignId_idx" ON "Campaign"("masterCampaignId");
