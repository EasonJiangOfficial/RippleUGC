-- Owner, 2026-10-19: a boosted UGC deal the plan no longer covers "will just be
-- there but u cant post more vids unless u switch it back to normal campaign".
-- The daily charge sweep no longer switches an unpaid deal to NORMAL; it stamps
-- this marker instead, and Boosted posting on the deal is blocked while it is set.
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "boostUnpaidAt" TIMESTAMP(3);
