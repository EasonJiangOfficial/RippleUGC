-- Persist the rich Sapient payload the UI now renders (3D brain + manipulation
-- panels). timeline already holds the per-second 7-network activations; add the
-- manipulation/sovereignty object and the buy-moment windows.

ALTER TABLE "SapientScan" ADD COLUMN "manipulation" JSONB;
ALTER TABLE "SapientScan" ADD COLUMN "buyMoments" JSONB;
