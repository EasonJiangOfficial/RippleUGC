-- Pre-V2 loyalty discount (30% off the first month) — write-once claim stamp.
-- Nullable with no default: every existing row reads "never claimed", which is
-- correct, so there is no backfill and no behaviour change until the coupon env
-- var (STRIPE_V2_LOYALTY_COUPON_ID) is set.
ALTER TABLE "User" ADD COLUMN "v2LoyaltyClaimedAt" TIMESTAMP(3);
