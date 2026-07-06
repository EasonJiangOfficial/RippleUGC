-- Per-creator Stripe promotion codes for referral checkout discounts.
ALTER TABLE "CreatorReferralCode" ADD COLUMN "stripePromotionCodeId" TEXT;
