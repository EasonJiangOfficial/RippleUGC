-- Referrer reward for the V2 LITE tier. Without it LITE conversions fell
-- through to `referrerRewardCents` (2500) — a bigger payout for a $49 Lite
-- signup than for a $149 Pro one.
ALTER TABLE "ReferralProgramSettings"
  ADD COLUMN IF NOT EXISTS "referrerRewardLiteCents" INTEGER NOT NULL DEFAULT 1000;
