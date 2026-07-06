-- Referral fraud hardening fields
ALTER TABLE "ReferralAttribution" ADD COLUMN IF NOT EXISTS "clickIpHash" TEXT;
ALTER TABLE "ReferralAttribution" ADD COLUMN IF NOT EXISTS "signupIpHash" TEXT;
ALTER TABLE "ReferralAttribution" ADD COLUMN IF NOT EXISTS "referredPaymentMethodFingerprint" TEXT;
ALTER TABLE "ReferralAttribution" ADD COLUMN IF NOT EXISTS "fraudFlags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
