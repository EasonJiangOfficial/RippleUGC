-- feat/creator-override-attribution — the brand and the creator used to write
-- the SAME PlatformPost.manualEarningsOverride column with NO attribution, so a
-- brand's manual payout adjustment was indistinguishable from the creator's own
-- self-override. These ADDITIVE, all-nullable columns record who set the current
-- override, the standard computed pay it replaced (whole cents), and an optional
-- reason — so the creator can see "Adjusted by your brand: $orig → $new".
--
-- ADDITIVE ONLY: no existing row is touched or rewritten. Legacy overrides read
-- overrideSource = NULL and fall back to the pre-attribution "Custom" badge.
ALTER TABLE "PlatformPost" ADD COLUMN "overrideSource" TEXT;
ALTER TABLE "PlatformPost" ADD COLUMN "overrideOriginalCents" INTEGER;
ALTER TABLE "PlatformPost" ADD COLUMN "overrideReason" TEXT;
