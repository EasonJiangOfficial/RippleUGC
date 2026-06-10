-- feat(payments): composable CPM payment component + per-creator overrides
--
-- 1. Campaign gains a CPM component (cpmRate / cpmViewUnit / cpmCapViews /
--    cpmTiers) composable with the existing base pay + view bonuses — any
--    subset of the three components may be active on one deal.
-- 2. PlatformPost gains matching *Snapshot columns, written on CREATE only at
--    sync time (same pattern as paymentPerVideoSnapshot) so a later rate edit
--    never reprices an already-synced post.
-- 3. PayCycleEntry gains a cpmPay line (totalPay = base/bonus combo + cpmPay).
-- 4. New CreatorPaymentOverride table: per-creator, per-FIELD overrides of the
--    campaign payment config (NULL column = inherit campaign value).
--
-- Additive + drift-safe (IF NOT EXISTS guards) — roll-forward only, no
-- backfill needed: every new column is nullable or carries the existing
-- behavior as its default, so historical rows are unaffected.

-- ── 1. Campaign CPM component ───────────────────────────────────────────────
ALTER TABLE "Campaign"
  ADD COLUMN IF NOT EXISTS "cpmRate" DECIMAL(12,4),
  ADD COLUMN IF NOT EXISTS "cpmViewUnit" INTEGER NOT NULL DEFAULT 1000,
  ADD COLUMN IF NOT EXISTS "cpmCapViews" INTEGER,
  ADD COLUMN IF NOT EXISTS "cpmTiers" JSONB;

-- ── 2. PlatformPost CPM snapshot (CREATE-only, like the existing snapshot) ──
ALTER TABLE "PlatformPost"
  ADD COLUMN IF NOT EXISTS "cpmRateSnapshot" DECIMAL(12,4),
  ADD COLUMN IF NOT EXISTS "cpmViewUnitSnapshot" INTEGER NOT NULL DEFAULT 1000,
  ADD COLUMN IF NOT EXISTS "cpmCapViewsSnapshot" INTEGER,
  ADD COLUMN IF NOT EXISTS "cpmTiersSnapshot" JSONB;

-- ── 3. PayCycleEntry CPM line ───────────────────────────────────────────────
ALTER TABLE "PayCycleEntry"
  ADD COLUMN IF NOT EXISTS "cpmPay" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- ── 4. Per-creator payment overrides ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "CreatorPaymentOverride" (
  "id"              TEXT NOT NULL,
  "campaignId"      TEXT NOT NULL,
  "creatorId"       TEXT NOT NULL,
  "paymentPerVideo" DECIMAL(12,2),
  "basePayMinViews" INTEGER,
  "viewBonuses"     JSONB,
  "viewBonusMode"   TEXT,
  "cpmRate"         DECIMAL(12,4),
  "cpmViewUnit"     INTEGER,
  "cpmCapViews"     INTEGER,
  "cpmTiers"        JSONB,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CreatorPaymentOverride_pkey" PRIMARY KEY ("id")
);

-- One override row per (campaign, creator).
CREATE UNIQUE INDEX IF NOT EXISTS "CreatorPaymentOverride_campaignId_creatorId_key"
  ON "CreatorPaymentOverride"("campaignId", "creatorId");

CREATE INDEX IF NOT EXISTS "CreatorPaymentOverride_creatorId_idx"
  ON "CreatorPaymentOverride"("creatorId");

-- FKs (guarded — re-running won't error). Cascade both ways: deleting the
-- campaign or the creator removes the override.
DO $$ BEGIN
  ALTER TABLE "CreatorPaymentOverride"
    ADD CONSTRAINT "CreatorPaymentOverride_campaignId_fkey"
    FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "CreatorPaymentOverride"
    ADD CONSTRAINT "CreatorPaymentOverride_creatorId_fkey"
    FOREIGN KEY ("creatorId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

-- RLS lockdown — same posture as every other public table (see
-- 20260609110000_enable_rls_all_public_tables): RLS on, zero policies
-- (implicit deny-all for anon/authenticated), REVOKE as defence-in-depth.
-- Prisma connects as postgres (BYPASSRLS) so app queries are unaffected.
ALTER TABLE "CreatorPaymentOverride" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "CreatorPaymentOverride" FROM anon, authenticated;
