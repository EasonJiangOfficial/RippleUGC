-- Auto-retry for TikTok targets that failed with the 24h active-creator cap
-- (reached_active_user_cap). `autoRetryAt` is when the cap-recovery cron may
-- next re-attempt the target (NULL = none scheduled); `autoRetryCount` bounds
-- the number of automatic attempts. See lib/posts/cap-retry.ts.
ALTER TABLE "PostTarget" ADD COLUMN "autoRetryAt" TIMESTAMP(3);
ALTER TABLE "PostTarget" ADD COLUMN "autoRetryCount" INTEGER NOT NULL DEFAULT 0;

-- The recovery cron scans status=FAILED AND autoRetryAt <= now; index the
-- schedule column so that sweep stays cheap as PostTarget grows.
CREATE INDEX "PostTarget_autoRetryAt_idx" ON "PostTarget"("autoRetryAt");
