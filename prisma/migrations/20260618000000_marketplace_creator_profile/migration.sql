-- Creator Marketplace — Phase 1 data model.
-- Purely ADDITIVE: new nullable/defaulted columns on Portfolio + two new tables.
-- No existing data is touched; every existing portfolio stays unlisted
-- (marketplaceListed defaults false), so the partial unique index below is
-- trivially satisfied on apply.

-- CreateEnum
CREATE TYPE "CreatorInquiryStatus" AS ENUM ('NEW', 'READ', 'ARCHIVED', 'SPAM');

-- AlterTable: opt-in marketplace listing fields on Portfolio
ALTER TABLE "Portfolio" ADD COLUMN     "marketplaceListed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Portfolio" ADD COLUMN     "marketplaceTags" TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE "Portfolio" ADD COLUMN     "headline" VARCHAR(160);

-- CreateTable: inbound inquiries from the public profile contact form
CREATE TABLE "CreatorInquiry" (
  "id" TEXT NOT NULL,
  "creatorId" TEXT NOT NULL,
  "portfolioId" TEXT NOT NULL,
  "fromName" VARCHAR(120) NOT NULL,
  "fromEmail" VARCHAR(254) NOT NULL,
  "fromBrand" VARCHAR(160),
  "message" TEXT NOT NULL,
  "status" "CreatorInquiryStatus" NOT NULL DEFAULT 'NEW',
  "sourceIpHash" VARCHAR(64),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CreatorInquiry_pkey" PRIMARY KEY ("id")
);

-- CreateTable: brand-side shortlist of creators saved from the directory
CREATE TABLE "SavedCreator" (
  "id" TEXT NOT NULL,
  "brandId" TEXT NOT NULL,
  "creatorId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SavedCreator_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Portfolio_marketplaceListed_idx" ON "Portfolio"("marketplaceListed");
CREATE INDEX "CreatorInquiry_creatorId_status_createdAt_idx" ON "CreatorInquiry"("creatorId", "status", "createdAt");
CREATE INDEX "CreatorInquiry_portfolioId_idx" ON "CreatorInquiry"("portfolioId");
CREATE INDEX "SavedCreator_brandId_createdAt_idx" ON "SavedCreator"("brandId", "createdAt");
CREATE INDEX "SavedCreator_creatorId_idx" ON "SavedCreator"("creatorId");
CREATE UNIQUE INDEX "SavedCreator_brandId_creatorId_key" ON "SavedCreator"("brandId", "creatorId");

-- AddForeignKey
ALTER TABLE "CreatorInquiry"
  ADD CONSTRAINT "CreatorInquiry_creatorId_fkey"
  FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CreatorInquiry"
  ADD CONSTRAINT "CreatorInquiry_portfolioId_fkey"
  FOREIGN KEY ("portfolioId") REFERENCES "Portfolio"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SavedCreator"
  ADD CONSTRAINT "SavedCreator_brandId_fkey"
  FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SavedCreator"
  ADD CONSTRAINT "SavedCreator_creatorId_fkey"
  FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Custom indexes (not expressible in schema.prisma; managed only here) ─────

-- At most ONE listed portfolio per claimed creator. A creator may own several
-- portfolio rows, but only one can be the public marketplace listing at a time.
-- Partial so unclaimed (userId NULL) and unlisted rows never collide.
CREATE UNIQUE INDEX "Portfolio_userId_listed_unique"
  ON "Portfolio"("userId")
  WHERE "userId" IS NOT NULL AND "marketplaceListed";

-- Tag-contains filter for the public directory, over listed rows only.
CREATE INDEX "Portfolio_marketplaceTags_gin_idx"
  ON "Portfolio" USING GIN ("marketplaceTags")
  WHERE "marketplaceListed";
