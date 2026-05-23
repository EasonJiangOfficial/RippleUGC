-- Add `brand` and `viewCount` columns to PortfolioAsset.
--
-- Only meaningful for VIRAL_SCREENSHOT kind — the legacy "Featured work"
-- section (which carried per-video brand + view count via formData) has been
-- removed; viral screenshots now carry that metadata per-asset instead, and
-- the scaffold's BrandBreakdown derives per-brand result rows directly from
-- viral assets.
--
-- Strictly additive: both columns are NULLABLE with no default. Existing
-- rows persist with NULL for both fields — the scaffold treats NULL as
-- "no caption" and the section self-hides when no row qualifies.

ALTER TABLE "PortfolioAsset"
  ADD COLUMN IF NOT EXISTS "brand"     TEXT,
  ADD COLUMN IF NOT EXISTS "viewCount" TEXT;
