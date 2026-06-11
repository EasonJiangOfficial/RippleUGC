-- Auto pay cycles: anchor settings on Campaign + manual-payment note on Payment.
-- All columns are additive and nullable; guarded so re-runs are no-ops.

-- MONTHLY: UTC day-of-month the auto cycle starts (1-28).
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "payCycleAnchorDay" INTEGER;

-- WEEKLY/BIWEEKLY: UTC weekday the auto cycle starts (0=Sunday .. 6=Saturday).
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "payCycleAnchorWeekday" INTEGER;

-- Free-form note on manually recorded (out-of-band) payments. Display-only.
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "note" TEXT;
