-- Org-account opt-out for the nightly creator-trend digest email. Honored for
-- the org account's own email in the digest fan-out
-- (worker/creator-trend-alerts.ts). Team members opt out per membership via
-- BrandTeamMember.emailOnCreatorAlerts (separate migration).
-- Additive + guarded (IF NOT EXISTS) + defaulted — drift-safe, roll-forward only.

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailOnCreatorAlerts" BOOLEAN NOT NULL DEFAULT true;
