BEGIN;
ALTER TABLE "SwelloOperation"
  ADD COLUMN "remoteStatus" TEXT,
  ADD COLUMN "remoteUrl" TEXT,
  ADD COLUMN "remotePostedAt" TIMESTAMP(3),
  ADD COLUMN "remoteObservedAt" TIMESTAMP(3),
  ADD COLUMN "statusCheckedAt" TIMESTAMP(3);
ALTER TABLE "SwelloOperation" ADD CONSTRAINT "SwelloOperation_remoteStatus_check"
  CHECK ("remoteStatus" IS NULL OR ("action" = 'SCHEDULE' AND "remoteStatus" IN ('scheduled', 'queued', 'assigned', 'in progress', 'posted', 'failed', 'cancelled')));
CREATE INDEX "SwelloOperation_action_state_statusCheckedAt_id_idx"
  ON "SwelloOperation"("action", "state", "statusCheckedAt", "id");
COMMIT;
