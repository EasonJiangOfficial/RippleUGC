-- Standalone master campaigns: masters no longer require a brand org.
ALTER TABLE "Campaign" ADD COLUMN "isMaster" BOOLEAN NOT NULL DEFAULT false;
-- Backfill: every legacy brand master (the row living on the brand org itself).
UPDATE "Campaign" SET "isMaster" = true WHERE "brandId" IS NOT NULL AND "userId" = "brandId";
