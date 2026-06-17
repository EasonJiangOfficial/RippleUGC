-- Pre-cycle funds check: Financial Connections balance snapshot on the brand
-- funding source. All columns nullable + backward-compatible (no backfill).
ALTER TABLE "BrandFundingSource"
  ADD COLUMN "financialConnectionsAccountId" TEXT,
  ADD COLUMN "balanceCents" INTEGER,
  ADD COLUMN "balanceCurrency" TEXT,
  ADD COLUMN "balanceAsOf" TIMESTAMP(3),
  ADD COLUMN "balanceFetchedAt" TIMESTAMP(3);
