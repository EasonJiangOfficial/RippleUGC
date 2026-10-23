-- Daily video target reminders (owner 2026-10-22): one opt-out for the morning
-- plan email and the two "still short" nudges, and the creator's IANA time zone
-- so each send lands at their local 08:00 / 14:00 / 19:00. Additive only:
-- defaulted boolean + nullable text, no backfill, IF NOT EXISTS so a replay in
-- any order succeeds.

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailOnDailyTarget" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "timezone" TEXT;
