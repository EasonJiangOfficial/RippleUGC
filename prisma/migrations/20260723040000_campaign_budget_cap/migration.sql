-- Campaign.budgetCap — brand-only PLANNING number. Optional $ cap on a
-- campaign's current pay-cycle spend. Purely ADDITIVE, nullable, no backfill.
-- Never a hard stop: nothing reads this to block posting or payouts; it only
-- drives the 80%/100% spend alerts (lib/alerts/budget-cap/).
-- Timestamp sorts after the preview-role-session migration (20260723030000).
-- DO NOT run against a DB — deploy is out-of-band (Vercel build migrate deploy).

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN "budgetCap" DECIMAL(12,2);
