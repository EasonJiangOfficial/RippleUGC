-- Pay stack 3: cycle payout maturity window (post-close earnings top-up).
-- Purely ADDITIVE — new columns/tables only, no rewrite of existing Campaign
-- rows, no backfill onto existing campaigns' cyclePayoutMode/maturityWindowDays
-- (both stay NULL = inherit the platform SiteSettings default, which stays
-- CYCLE_ONLY — a money-behavior seam must never change silently for an
-- existing brand). The ONE seeded-row UPDATE below only touches the
-- singleton SiteSettings.viewFreezeDays default bump (30 -> 14), matching the
-- new schema @default and lib/view-freeze.ts's DEFAULT_VIEW_FREEZE_DAYS.
-- Timestamp sorts after 20260723080000_pay_cycle_escrow_round2.
-- DO NOT run against a DB — deploy is out-of-band.

-- Campaign.cyclePayoutMode / maturityWindowDays: nullable per-campaign
-- overrides, mirroring viewAggregationMode/viewFreezeDays's convention. NULL
-- = inherit SiteSettings (every existing row stays NULL = byte-identical).
-- New brand campaigns get MATURITY_WINDOW/14 at CREATE time in app code
-- (lib/brand-campaign.ts) — deliberately NOT a column default.
ALTER TABLE "Campaign" ADD COLUMN "cyclePayoutMode" TEXT,
ADD COLUMN "maturityWindowDays" INTEGER;

-- SiteSettings: platform defaults for the two new resolvers
-- (lib/pay-cycle-maturity.ts). cyclePayoutMode stays CYCLE_ONLY (no silent
-- money-behavior change for existing brands); maturityWindowDays defaults 14
-- to match the new Campaign/viewFreezeDays convention. viewFreezeDays' OWN
-- default bumps 30 -> 14 in the same statement (owner ruling, pay stack 3).
ALTER TABLE "SiteSettings" ADD COLUMN "cyclePayoutMode" TEXT NOT NULL DEFAULT 'CYCLE_ONLY',
ADD COLUMN "maturityWindowDays" INTEGER NOT NULL DEFAULT 14,
ALTER COLUMN "viewFreezeDays" SET DEFAULT 14;

-- Seeded-row data migration: bump the EXISTING singleton row's viewFreezeDays
-- the same way the schema default just changed, but ONLY if it is still
-- sitting at the old default (a brand/admin that already customized it away
-- from 30 keeps their explicit choice — this is a default bump, not a
-- forced rewrite). Does NOT touch any Campaign row.
UPDATE "SiteSettings" SET "viewFreezeDays" = 14 WHERE id = 'default' AND "viewFreezeDays" = 30;

-- PayCycleMaturitySettlement: net-new settlement track, opened inside
-- closePayCycle's own transaction (status PENDING) only when the resolved
-- cyclePayoutMode is MATURITY_WINDOW. NEVER mutates PayCycleEntry/Payment.
CREATE TABLE "PayCycleMaturitySettlement" (
    "id" TEXT NOT NULL,
    "payCycleId" TEXT NOT NULL,
    "windowEndsAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "settledAt" TIMESTAMP(3),
    "entriesJson" JSONB,
    "totalDeltaCents" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayCycleMaturitySettlement_pkey" PRIMARY KEY ("id")
);

-- PayCycleMaturityPayment: the maturity-window equivalent of Payment,
-- mirroring its shape. originPayCycleId is a PLAIN (non-unique) reference —
-- never Payment.payCycleId, whose partial unique index on
-- (payCycleId, creatorId) would collide with the cycle's own close-time
-- Payment row for the same creator.
CREATE TABLE "PayCycleMaturityPayment" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "originPayCycleId" TEXT NOT NULL,
    "brandId" TEXT,
    "creatorId" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "method" TEXT,
    "provider" TEXT,
    "providerPayoutId" TEXT,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "referenceId" TEXT,
    "failureReason" TEXT,
    "approvedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "note" TEXT,
    "deletedBrandEmail" TEXT,
    "deletedBrandName" TEXT,
    "deletedCreatorEmail" TEXT,
    "deletedCreatorName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayCycleMaturityPayment_pkey" PRIMARY KEY ("id")
);

-- EscrowMaturityReservation: PARALLEL to EscrowReservation (never sharing its
-- table or unique constraint), keyed by settlementId — NOT payCycleId, so a
-- cycle can independently hold both a close-time EscrowReservation and a
-- later EscrowMaturityReservation once its maturity window resolves.
CREATE TABLE "EscrowMaturityReservation" (
    "id" TEXT NOT NULL,
    "escrowAccountId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "consumedCents" INTEGER NOT NULL DEFAULT 0,
    "releasedCents" INTEGER NOT NULL DEFAULT 0,
    "status" "EscrowReservationStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "EscrowMaturityReservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PayCycleMaturitySettlement_payCycleId_key" ON "PayCycleMaturitySettlement"("payCycleId");

-- CreateIndex
CREATE INDEX "PayCycleMaturitySettlement_status_windowEndsAt_idx" ON "PayCycleMaturitySettlement"("status", "windowEndsAt");

-- CreateIndex
CREATE INDEX "PayCycleMaturityPayment_settlementId_idx" ON "PayCycleMaturityPayment"("settlementId");

-- CreateIndex
CREATE INDEX "PayCycleMaturityPayment_originPayCycleId_idx" ON "PayCycleMaturityPayment"("originPayCycleId");

-- CreateIndex
CREATE INDEX "PayCycleMaturityPayment_brandId_idx" ON "PayCycleMaturityPayment"("brandId");

-- CreateIndex
CREATE INDEX "PayCycleMaturityPayment_creatorId_idx" ON "PayCycleMaturityPayment"("creatorId");

-- CreateIndex
CREATE INDEX "PayCycleMaturityPayment_status_createdAt_idx" ON "PayCycleMaturityPayment"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EscrowMaturityReservation_settlementId_key" ON "EscrowMaturityReservation"("settlementId");

-- CreateIndex
CREATE INDEX "EscrowMaturityReservation_escrowAccountId_status_idx" ON "EscrowMaturityReservation"("escrowAccountId", "status");

-- CreateIndex
CREATE INDEX "EscrowMaturityReservation_brandId_idx" ON "EscrowMaturityReservation"("brandId");

-- AddForeignKey
ALTER TABLE "PayCycleMaturitySettlement" ADD CONSTRAINT "PayCycleMaturitySettlement_payCycleId_fkey" FOREIGN KEY ("payCycleId") REFERENCES "PayCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayCycleMaturityPayment" ADD CONSTRAINT "PayCycleMaturityPayment_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "PayCycleMaturitySettlement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayCycleMaturityPayment" ADD CONSTRAINT "PayCycleMaturityPayment_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayCycleMaturityPayment" ADD CONSTRAINT "PayCycleMaturityPayment_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscrowMaturityReservation" ADD CONSTRAINT "EscrowMaturityReservation_escrowAccountId_fkey" FOREIGN KEY ("escrowAccountId") REFERENCES "EscrowAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscrowMaturityReservation" ADD CONSTRAINT "EscrowMaturityReservation_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "PayCycleMaturitySettlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Row-Level Security: enable RLS on every new table, role-safe (mirrors
-- 20260723060000_escrow_ledger_core's idiom — REVOKE guarded on role
-- existence so this also replays on a plain Postgres lacking the Supabase
-- anon/authenticated roles).
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'PayCycleMaturitySettlement');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'PayCycleMaturitySettlement'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'PayCycleMaturitySettlement'); END IF;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'PayCycleMaturityPayment');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'PayCycleMaturityPayment'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'PayCycleMaturityPayment'); END IF;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EscrowMaturityReservation');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EscrowMaturityReservation'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EscrowMaturityReservation'); END IF;
END $$;
