-- Per-admin opt-out for ops/system alert emails (system-health digest,
-- capacity early-warning, anomaly alerts). Honored when adminRecipients()
-- falls back to adminRole=ADMIN users. DB setting + ADMIN_ALERT_EMAILS
-- remain authoritative when set. Additive + guarded + defaulted.

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailOnOpsAlerts" BOOLEAN NOT NULL DEFAULT true;
