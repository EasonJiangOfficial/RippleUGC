-- Creator Marketplace auto-listing: per-creator public slug + opt-out.
-- Additive. marketplaceSlug is nullable so the column lands before the backfill
-- (scripts/backfill-marketplace-slugs.ts); a Postgres unique index treats NULLs
-- as distinct, so un-slugged rows never collide. Existing creators are visible
-- by default (marketplaceHidden=false).

ALTER TABLE "User" ADD COLUMN     "marketplaceSlug" TEXT;
ALTER TABLE "User" ADD COLUMN     "marketplaceHidden" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "User_marketplaceSlug_key" ON "User"("marketplaceSlug");
