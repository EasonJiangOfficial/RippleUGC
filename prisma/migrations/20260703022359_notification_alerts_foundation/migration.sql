-- Creator alerts foundation (owner 2026-07-02): per-event idempotency + opt-outs.
ALTER TABLE "Notification" ADD COLUMN "dedupeKey" TEXT;
CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailOnAccountAlerts" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailOnEarnings" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailOnCampaignUpdates" BOOLEAN NOT NULL DEFAULT true;
