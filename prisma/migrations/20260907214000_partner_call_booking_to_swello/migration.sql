-- Repoint every boosted partner-call booking still using Ripple's retired
-- Google appointment schedule to the Swello onboarding calendar.
--
-- The value remains admin-editable. The guarded UPDATE deliberately preserves
-- any custom URL an operator already configured.

ALTER TABLE "SiteSettings"
  ALTER COLUMN "partnerCallBookingUrl"
  SET DEFAULT 'https://calendly.com/swello-ai/onboarding';

UPDATE "SiteSettings"
  SET "partnerCallBookingUrl" = 'https://calendly.com/swello-ai/onboarding'
  WHERE "partnerCallBookingUrl" = 'https://calendar.app.google/qxYquvptmbEYugkJA';
