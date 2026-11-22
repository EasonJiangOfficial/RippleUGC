-- Shutdown mode (lib/shutdown.ts). Owner, 2026-11-22: "Pause all posting and
-- prevent people from logging into their accounts. I am shutting down Ripple".
-- Data only: SiteSettings.maintenanceMode now means "Ripple is shut down; only
-- full admins can sign in". The row is a singleton ('default'); create it if
-- this database never had one. Turn it off again in admin -> Settings.
INSERT INTO "SiteSettings" ("id", "maintenanceMode", "updatedAt")
VALUES ('default', true, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO UPDATE
SET "maintenanceMode" = true, "updatedAt" = CURRENT_TIMESTAMP;
