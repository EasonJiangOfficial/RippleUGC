-- feat/tier-evaluation-mode — a brand can choose HOW a payout CPM rate-tier
-- threshold is evaluated across a creator's period videos. ADDITIVE ONLY: three
-- new columns, all defaulted so EVERY existing row keeps today's PER_VIDEO
-- behavior byte-identical. No data is dropped, rewritten, or backfilled beyond
-- the column default the engine stamps on existing rows.
--
--   PER_VIDEO (default)  — each video's own best-platform views walk the tiers.
--   COMBINED_BRACKETED   — cumulative period views walk the tiers marginally.
--   COMBINED_FLAT        — crossing a threshold reprices ALL period views.
--
-- Only the CPM tier lane is affected — base pay stays per-video and view
-- bonuses stay cumulative (lib/pay-cpm.ts + lib/pay-aggregate.ts).

-- Campaign-level policy (brand-settable). NOT NULL + default so pre-existing
-- campaigns read PER_VIDEO.
ALTER TABLE "Campaign" ADD COLUMN "tierEvaluationMode" TEXT NOT NULL DEFAULT 'PER_VIDEO';

-- Per-post snapshot, captured at sync CREATE time (lib/sync/campaign-pay-snapshot.ts)
-- so a mid-cycle campaign change never reprices already-synced posts. NOT NULL +
-- default so every historical post reads PER_VIDEO.
ALTER TABLE "PlatformPost" ADD COLUMN "tierEvaluationModeSnapshot" TEXT NOT NULL DEFAULT 'PER_VIDEO';

-- Per-creator override lane — NULLABLE (null = inherit the campaign's value),
-- matching every other CreatorPaymentOverride column.
ALTER TABLE "CreatorPaymentOverride" ADD COLUMN "tierEvaluationMode" TEXT;
