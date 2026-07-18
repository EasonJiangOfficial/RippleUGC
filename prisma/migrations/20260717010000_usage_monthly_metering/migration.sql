-- Per-user cost dashboard metering (2026-07 design). Adds the dimensional
-- UsageMonthly rollup table (lib/usage/meter.ts is the sole writer) and
-- EmailOutbox.costOwnerUserId (cost-attribution tag set by producers at
-- enqueue; see lib/email/outbox.ts). Generated via `prisma migrate diff
-- --from-migrations ./prisma/migrations --to-schema-datamodel
-- prisma/schema.prisma --shadow-database-url <local> --script` per
-- prisma/migrations/README.md.

-- AlterTable
ALTER TABLE "EmailOutbox" ADD COLUMN     "costOwnerUserId" TEXT;

-- CreateTable
CREATE TABLE "UsageMonthly" (
    "id" TEXT NOT NULL,
    "attributionKey" TEXT NOT NULL,
    "userId" TEXT,
    "month" DATE NOT NULL,
    "provider" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "model" TEXT NOT NULL DEFAULT '',
    "unit" TEXT NOT NULL,
    "quantity" BIGINT NOT NULL DEFAULT 0,
    "estimatedQty" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UsageMonthly_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UsageMonthly_month_idx" ON "UsageMonthly"("month");

-- CreateIndex
CREATE INDEX "UsageMonthly_userId_month_idx" ON "UsageMonthly"("userId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "UsageMonthly_attributionKey_month_provider_operation_model__key" ON "UsageMonthly"("attributionKey", "month", "provider", "operation", "model", "unit");

-- AddForeignKey
ALTER TABLE "UsageMonthly" ADD CONSTRAINT "UsageMonthly_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

