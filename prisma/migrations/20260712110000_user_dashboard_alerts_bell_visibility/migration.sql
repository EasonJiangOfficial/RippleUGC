-- Org-level (brand/community) visibility toggles: hide the dashboard
-- "Team alerts" strip and/or the global notification bell for that org's
-- sessions. Both default TRUE so every existing brand/community row keeps
-- the current (both-visible) behavior; only an org owner explicitly turning
-- one off in Settings flips it. Additive, no backfill needed.
ALTER TABLE "User" ADD COLUMN "showDashboardAlerts" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "User" ADD COLUMN "showNotificationBell" BOOLEAN NOT NULL DEFAULT true;
