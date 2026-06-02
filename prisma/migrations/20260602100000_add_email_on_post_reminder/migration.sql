-- Per-user opt-out for the warm-up reminder email, sent ~5 minutes before a
-- scheduled post goes live (telling the user to warm up the accounts the post
-- will publish to). Defaults ON so the reminder reaches everyone unless they
-- explicitly disable it in Settings — matching emailOnPostSuccess /
-- emailOnPostFailure.
ALTER TABLE "User" ADD COLUMN "emailOnPostReminder" BOOLEAN NOT NULL DEFAULT true;
