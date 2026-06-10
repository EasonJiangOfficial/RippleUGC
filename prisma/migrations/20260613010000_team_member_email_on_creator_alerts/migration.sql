-- Per-membership opt-out for the nightly creator-trend digest email: the same
-- user can opt in on one org and out on another. The org account's own toggle
-- is User.emailOnCreatorAlerts (separate migration).
-- Additive + guarded (IF NOT EXISTS) + defaulted — drift-safe, roll-forward only.

ALTER TABLE "BrandTeamMember" ADD COLUMN IF NOT EXISTS "emailOnCreatorAlerts" BOOLEAN NOT NULL DEFAULT true;
