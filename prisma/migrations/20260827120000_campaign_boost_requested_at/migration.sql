-- The PENDING BOOST marker (owner 2026-08-27: a UGC Deal created through the
-- Boosted path must read as Boosted straight away, instead of being silently
-- left NORMAL because the partner call gate refused the charge).
--
-- ⛔ THIS COLUMN IS NOT MONEY. `BOOSTED_CAMPAIGN_WHERE` still selects on
-- `fulfilment` alone, so a pending row is invisible to the entitlement count,
-- the recurring charge sweep and the admin usage roll-up. Only the charge in
-- `boostCampaign` flips `fulfilment`, and that clears this column.
--
-- Additive and idempotent: replays from an empty database and re-runs safely.
ALTER TABLE "Campaign"
  ADD COLUMN IF NOT EXISTS "boostRequestedAt" TIMESTAMP(3);
