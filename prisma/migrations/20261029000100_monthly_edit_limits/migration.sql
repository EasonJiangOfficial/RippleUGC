-- Included monthly edits (owner, 2026-10-23: "Just offer editing services for
-- Pro and Max. Don't offer any credits."). An admin sets how many edits each
-- plan includes per billing period; NULL = unlimited. An edit over the limit
-- debits purchased credits (lib/editor/monthly-edit-budget.ts).
--
-- Additive only: two nullable INTEGER columns with a DEFAULT, so Postgres fills
-- the existing SiteSettings row (production has 1) with 7 / 11. IF NOT EXISTS,
-- so a replay in any order succeeds.

-- AlterTable
ALTER TABLE "SiteSettings" ADD COLUMN IF NOT EXISTS "proMonthlyEditLimit" INTEGER DEFAULT 7;
ALTER TABLE "SiteSettings" ADD COLUMN IF NOT EXISTS "maxMonthlyEditLimit" INTEGER DEFAULT 11;
