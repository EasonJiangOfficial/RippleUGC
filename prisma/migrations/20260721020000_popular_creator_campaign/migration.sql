-- Popular Creators "Assign to campaign…" persistence fix.
--
-- Bug: assigning a creator to a campaign in Admin → Inspiration → Popular
-- Creators showed a success toast but never persisted the binding, so the
-- campaign <select> reset to the placeholder on the next render. This adds
-- PublicCreator.popularCampaignId (provenance only — popularNicheId, derived
-- from the campaign at assign time, is what actually drives which members see
-- the creator) so the UI can render the persisted assignment.
--
-- Additive only. ON DELETE SET NULL matches the existing popularNicheId FK
-- (PublicCreator_popularNicheId_fkey) — a retired campaign clears the
-- provenance field but never drags isPopular/popularNicheId down with it.

-- AlterTable
ALTER TABLE "PublicCreator" ADD COLUMN     "popularCampaignId" TEXT;

-- CreateIndex
CREATE INDEX "PublicCreator_popularCampaignId_idx" ON "PublicCreator"("popularCampaignId");

-- AddForeignKey
ALTER TABLE "PublicCreator" ADD CONSTRAINT "PublicCreator_popularCampaignId_fkey" FOREIGN KEY ("popularCampaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;
