-- Owner, 2026-09-16: one welcome video, shown in a once-only popup the first
-- time a creator enters the app. Nullable, no default, no backfill: every
-- existing creator (and every new one) sees the popup once.
ALTER TABLE "User" ADD COLUMN "welcomeVideoSeenAt" TIMESTAMP(3);
