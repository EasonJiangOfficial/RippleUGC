-- Pay stack 2: view aggregation mode, per-campaign counting window, retainer.
-- Purely ADDITIVE — new columns only, no backfill, no rewrite of existing rows.
-- Timestamp sorts after 20260723030000_preview_role_session.
-- DO NOT run against a DB — deploy is out-of-band.

-- Campaign.viewAggregationMode: HIGHEST (default = today's best-platform-max
-- behavior, byte-identical for every existing row) | COMBINED (sum platform
-- views within a video-identity group).
ALTER TABLE "Campaign" ADD COLUMN "viewAggregationMode" TEXT NOT NULL DEFAULT 'HIGHEST';

-- Campaign.viewFreezeDays: nullable per-campaign counting window. NULL =
-- inherit SiteSettings.viewFreezeDays (every existing row stays NULL =
-- byte-identical). New brand campaigns get 14 at CREATE time in app code —
-- deliberately NOT a column default, which would stamp existing rows.
ALTER TABLE "Campaign" ADD COLUMN "viewFreezeDays" INTEGER;

-- Campaign retainer: fixed per-creator-per-cycle amount, paid at cycle
-- aggregation to every active roster member (zero-post creators included).
ALTER TABLE "Campaign" ADD COLUMN "retainerEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Campaign" ADD COLUMN "retainerAmount" DECIMAL(12,2);

-- PayCycleEntry.retainerPay: the retainer's own audit line on each entry
-- (totalPay = video lanes + retainerPay). Default 0 for every existing row.
ALTER TABLE "PayCycleEntry" ADD COLUMN "retainerPay" DECIMAL(12,2) NOT NULL DEFAULT 0;
