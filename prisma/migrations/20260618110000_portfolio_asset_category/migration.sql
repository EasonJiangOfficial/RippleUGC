-- Portfolio-display CATEGORY for showcase video grouping.
-- Nullable: NULL means NORMAL (the effective default), so existing rows are
-- unchanged and the worker's brief stays byte-identical for any portfolio that
-- never categorized a video. Stored as text (no DB enum) so a future category
-- needs no migration.
ALTER TABLE "PortfolioAsset" ADD COLUMN "category" TEXT;
