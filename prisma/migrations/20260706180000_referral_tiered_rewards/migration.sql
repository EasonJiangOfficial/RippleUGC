-- Tiered referrer rewards by referred creator plan (Pro vs Max).
ALTER TABLE "ReferralProgramSettings" ADD COLUMN "referrerRewardProCents" INTEGER NOT NULL DEFAULT 2000;
ALTER TABLE "ReferralProgramSettings" ADD COLUMN "referrerRewardMaxCents" INTEGER NOT NULL DEFAULT 3000;
