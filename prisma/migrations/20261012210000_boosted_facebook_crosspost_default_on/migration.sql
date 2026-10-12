-- Owner 2026-10-12: "it should be enabled be defulat and be opt out".
-- 20261012180000_campaign_boosted_facebook_crosspost backfilled existing
-- BOOSTED deals to OFF to avoid a silent 2-platform price change; the owner
-- reversed that call. Every existing boosted UGC deal is now ON, and its
-- creator opts out with the switch on the deal page. New deals already start
-- ON (column default). Posts already scheduled keep their own stamp: only
-- posts created after this run inherit the deal value.
UPDATE "Campaign"
SET "boostedFacebookCrosspost" = true
WHERE "fulfilment" = 'BOOSTED'
  AND "boostedFacebookCrosspost" = false;
