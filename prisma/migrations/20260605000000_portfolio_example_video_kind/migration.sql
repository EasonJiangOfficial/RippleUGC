-- Add the EXAMPLE_VIDEO value to PortfolioAssetKind.
--
-- Creators can now showcase uploaded video clips in the portfolio "best work"
-- section alongside viral screenshots. Each EXAMPLE_VIDEO asset reuses the
-- existing `brand` + `viewCount` columns (same as VIRAL_SCREENSHOT) so a clip
-- can be tagged with the brand it was made for and its organic reach.
-- Videos are self-hosted files (native <video>), never social embeds.
ALTER TYPE "PortfolioAssetKind" ADD VALUE IF NOT EXISTS 'EXAMPLE_VIDEO';
