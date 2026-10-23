-- Prospective defaults only. Existing settings and earned commission history
-- are intentionally untouched; production config is updated as a separate,
-- explicitly scoped operational step.
ALTER TABLE "ReferralProgramSettings"
  ALTER COLUMN "referrerRewardCents" SET DEFAULT 500,
  ALTER COLUMN "referrerRewardLiteCents" SET DEFAULT 500,
  ALTER COLUMN "referrerRewardProCents" SET DEFAULT 1500,
  ALTER COLUMN "referrerRewardMaxCents" SET DEFAULT 3000;
