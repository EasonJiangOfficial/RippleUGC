-- One-time flat rate pay lane (owner 2026-07-26).
--
-- A THIRD fixed-amount lane, distinct from both neighbours it sits between:
--   * Campaign.paymentPerVideo  — pays per VIDEO,
--   * Campaign.retainerAmount   — pays every CYCLE (recurring),
--   * Campaign.flatRateAmount   — pays exactly ONCE per creator per campaign.
--
-- Three additive changes, no backfill and no rewrite of existing rows:
--
--   1. Campaign.flatRateEnabled / flatRateAmount — the lane config. The
--      BOOLEAN carries a NOT NULL DEFAULT false so every existing campaign is
--      created with the lane OFF, i.e. byte-identical pay behaviour. The
--      amount is NULLable (lane inactive when NULL or <= 0), mirroring
--      retainerAmount exactly.
--
--   2. PayCycleEntry.flatRatePay — the per-entry money line, NOT NULL
--      DEFAULT 0 so every historical entry reads as "no flat rate paid" and
--      no persisted totalPay changes.
--
--   3. CampaignFlatRateClaim — the once-only record. The
--      UNIQUE ("campaignId", "creatorId") index IS the money-correctness
--      guarantee: Postgres, not application logic, is what makes a second
--      flat-rate payment to the same creator on the same campaign impossible.
--      lib/pay-cycle-service.ts closePayCycle inserts these inside the same
--      transaction that materialises the cycle's entries, while holding the
--      campaign boundary advisory lock, so a race can only ever abort the
--      close (fail-closed) — never double-pay.
--
--      "payCycleId" is deliberately a PLAIN column with NO foreign key,
--      matching PayCycleMaturityPayment."originPayCycleId". A cascading FK
--      would make deleting a pay cycle silently resurrect an already-paid
--      flat rate; the claim has to outlive the cycle that spent it.
--
-- IF NOT EXISTS on every statement keeps this idempotent against a partially
-- applied or re-run migration.

ALTER TABLE "Campaign"
  ADD COLUMN IF NOT EXISTS "flatRateEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "flatRateAmount" DECIMAL(12,2);

ALTER TABLE "PayCycleEntry"
  ADD COLUMN IF NOT EXISTS "flatRatePay" DECIMAL(12,2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "CampaignFlatRateClaim" (
  "id" TEXT NOT NULL,
  "campaignId" TEXT NOT NULL,
  "creatorId" TEXT NOT NULL,
  "payCycleId" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "CampaignFlatRateClaim_pkey" PRIMARY KEY ("id")
);

-- THE once-only constraint.
CREATE UNIQUE INDEX IF NOT EXISTS "CampaignFlatRateClaim_campaignId_creatorId_key"
  ON "CampaignFlatRateClaim" ("campaignId", "creatorId");

CREATE INDEX IF NOT EXISTS "CampaignFlatRateClaim_payCycleId_idx"
  ON "CampaignFlatRateClaim" ("payCycleId");

CREATE INDEX IF NOT EXISTS "CampaignFlatRateClaim_creatorId_idx"
  ON "CampaignFlatRateClaim" ("creatorId");

DO $$
BEGIN
  ALTER TABLE "CampaignFlatRateClaim"
    ADD CONSTRAINT "CampaignFlatRateClaim_campaignId_fkey"
    FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "CampaignFlatRateClaim"
    ADD CONSTRAINT "CampaignFlatRateClaim_creatorId_fkey"
    FOREIGN KEY ("creatorId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Row-Level Security — a post-baseline CREATE TABLE must enable RLS in its
-- own migration (docs/SECURITY.md "New tables MUST get RLS"; the baseline's
-- catalog-driven pg_tables scan only covers tables that existed AT ITS apply
-- time). Doubly important here: this table IS the once-only payment guarantee,
-- so anon read/write access to it would be a money-integrity hole, not just a
-- data leak. Role-safe: guards on role existence so this also replays cleanly
-- on a plain Postgres that lacks the Supabase anon/authenticated roles.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'CampaignFlatRateClaim');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'CampaignFlatRateClaim');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'CampaignFlatRateClaim');
  END IF;
END $$;
