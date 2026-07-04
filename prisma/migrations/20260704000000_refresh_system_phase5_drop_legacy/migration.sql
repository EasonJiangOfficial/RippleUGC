-- Refresh system Phase 5 (#177): drop legacy InspirationSource + InspirationVideo.
-- CampaignRefreshLink + RefreshTarget are authoritative; backfill completed in prior phases.

DROP TABLE IF EXISTS "InspirationVideo";
DROP TABLE IF EXISTS "InspirationSource";
