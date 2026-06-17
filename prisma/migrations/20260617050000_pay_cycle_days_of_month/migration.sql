-- DAYS_OF_MONTH recurring pay cadence: a sorted set of UTC days-of-month a
-- campaign pays on (e.g. {10,20,30}). Backward-compatible: existing campaigns
-- default to an empty array (no DAYS_OF_MONTH schedule). payCycleFrequency
-- gains a new accepted string value "DAYS_OF_MONTH" (column type unchanged).
ALTER TABLE "Campaign"
  ADD COLUMN "payCycleAnchorDays" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];
