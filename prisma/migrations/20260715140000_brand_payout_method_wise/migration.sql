-- Brand-choice payout rail: "All brands to choose the payment method, Wise or Stripe".
-- Each brand (role=BRAND User row) picks how its pay cycles pay creators at close:
--   STRIPE_CONNECT (default, back-compat) — brand's connected bank auto-debited at
--     close, brand covers Connect fees (the existing rail; every existing brand keeps
--     this behaviour byte-identical because the column defaults to STRIPE_CONNECT).
--   WISE — automatic batch payout at close from the brand's own Wise balance.
--
-- Plus an INDEPENDENT admin kill switch for the Wise lane on SiteSettings, mirroring
-- stripeConnectEnabled. Both additive + defaulted, so no existing row changes behaviour.

-- Enum first (idempotent guard so a re-run on a partially-applied DB is safe).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'BrandPayoutMethod') THEN
    CREATE TYPE "BrandPayoutMethod" AS ENUM ('STRIPE_CONNECT', 'WISE');
  END IF;
END$$;

-- Brand-level choice column. NOT NULL with a default so every existing brand row is
-- back-filled to STRIPE_CONNECT (the pre-existing behaviour) atomically.
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "brandPayoutMethod" "BrandPayoutMethod" NOT NULL DEFAULT 'STRIPE_CONNECT';

-- Independent admin kill switch for the Wise batch-payout lane (default ON).
ALTER TABLE "SiteSettings"
  ADD COLUMN IF NOT EXISTS "wisePayoutsEnabled" BOOLEAN NOT NULL DEFAULT true;
