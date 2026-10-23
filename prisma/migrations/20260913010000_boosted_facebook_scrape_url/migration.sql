-- Optional analytics-only Facebook Page/public-profile URL on the Boosted
-- Instagram posting account. It does not create a Facebook posting identity.
ALTER TABLE "ConnectedAccount" ADD COLUMN "boostedFacebookScrapeUrl" TEXT;
