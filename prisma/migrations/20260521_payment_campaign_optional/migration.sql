-- Make Payment.campaignId nullable and SET NULL on campaign delete (audit
-- codex review). Previously the FK was ON DELETE RESTRICT with a required
-- column, so deleting a campaign that had any Payment row failed with a
-- foreign-key violation — the graceful-dissolution path rolled back and
-- returned 500. A Payment is a financial record and must outlive its
-- campaign, so the campaign link is nulled instead of blocking the delete.

-- 1. Allow NULL on the column.
ALTER TABLE "Payment" ALTER COLUMN "campaignId" DROP NOT NULL;

-- 2. Recreate the FK with ON DELETE SET NULL (was ON DELETE RESTRICT).
ALTER TABLE "Payment" DROP CONSTRAINT "Payment_campaignId_fkey";
ALTER TABLE "Payment"
  ADD CONSTRAINT "Payment_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
