-- Cross-border payouts: creation-intent country on User.
-- Persists the chosen payout country BEFORE the Stripe Express account is created,
-- so a DB-write failure after a successful Stripe create cannot be retried under a
-- different country (the immutability guard reads this even when no
-- ConnectedPayoutAccount row exists yet). Additive + nullable; existing rows stay
-- NULL and behave exactly as before (default US on create).
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "payoutAccountCountryIntent" TEXT;
