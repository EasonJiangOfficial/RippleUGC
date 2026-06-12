-- Actor stamp for the "Mark Irrelevant" flag: who set the CURRENT mark.
-- Values going forward are "BRAND" | "CREATOR"; legacy rows may carry the
-- acting brand-side userId (treated as BRAND) and null + a non-null
-- markedIrrelevantAt is a legacy brand mark (also treated as BRAND). The
-- column already exists on databases migrated through
-- 20260609140000_platform_post_marked_irrelevant - the IF NOT EXISTS guard
-- makes this a safe no-op there. Additive + nullable - roll-forward only.

ALTER TABLE "PlatformPost" ADD COLUMN IF NOT EXISTS "markedIrrelevantBy" TEXT;
