-- feat/connect-admin-toggle-golive — replace the STRIPE_CONNECT_ENABLED env flag
-- with a DB-backed admin toggle on the singleton SiteSettings row.
--
-- ADDITIVE ONLY: adds one boolean column with a DEFAULT of true (Stripe Connect
-- automatic payouts are ON by default now that the platform Connect profile is
-- live). Existing rows backfill to true via the DEFAULT; no data is rewritten.
-- Admins flip it OFF from /admin settings to fall new cycles back to the manual
-- PayPal/Wise lane. Turning it off does NOT claw back in-flight transfers.
ALTER TABLE "SiteSettings"
  ADD COLUMN "stripeConnectEnabled" BOOLEAN NOT NULL DEFAULT true;
