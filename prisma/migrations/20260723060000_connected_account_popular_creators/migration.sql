-- Connected-account auto-sourcing for the popular-creators corpus (owner
-- ruling 2026-07-23): every social account a platform creator connects now
-- joins PublicCreator automatically via the reconciler in
-- lib/inspiration/connected-account-popular-sync.ts.
--
-- Purely ADDITIVE on the existing PublicCreator table — no backfill needed:
-- every pre-existing row is admin-curated, and `source` defaults to ADMIN so
-- those rows are byte-identical in meaning after this migration. The
-- reconciler's own first tick is the "backfill" for platform-connected
-- accounts (idempotent upsert over the full ConnectedAccount set).
--
-- DO NOT run against a DB — deploy is out-of-band (see prisma/migrations/README.md).

-- CreateEnum
CREATE TYPE "PublicCreatorSource" AS ENUM ('ADMIN', 'PLATFORM');

-- AlterTable
ALTER TABLE "PublicCreator" ADD COLUMN     "source" "PublicCreatorSource" NOT NULL DEFAULT 'ADMIN',
ADD COLUMN     "sourcedFromConnectedAccountId" TEXT,
ADD COLUMN     "autoActive" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "excludedByAdmin" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "maxVideoViews" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "PublicCreator_source_autoActive_idx" ON "PublicCreator"("source", "autoActive");

-- CreateIndex
CREATE INDEX "PublicCreator_sourcedFromConnectedAccountId_idx" ON "PublicCreator"("sourcedFromConnectedAccountId");

-- AddForeignKey
ALTER TABLE "PublicCreator" ADD CONSTRAINT "PublicCreator_sourcedFromConnectedAccountId_fkey" FOREIGN KEY ("sourcedFromConnectedAccountId") REFERENCES "ConnectedAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
