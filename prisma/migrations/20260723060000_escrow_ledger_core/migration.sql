-- Escrow epic — U1: ledger schema + core (inert infrastructure).
-- ADDITIVE ONLY: new tables + one nullable-with-default column on User
-- (escrowEnabled, defaults false). No existing column is altered and no
-- existing table's data is touched. Nothing outside lib/escrow/* reads or
-- writes these tables yet, and User.escrowEnabled is not read by any
-- close/payout code path in this unit — zero behavior change for every
-- existing brand. See /Users/easonjiangabc/Desktop/RIPPLE-ESCROW-PAYMENTS-SPEC.md §2.
--
-- NEVER run this against any DB from an agent session — it lands in
-- production via the normal deploy path only.
--
-- Verification round 1 (adversarial review of PR #989): EscrowAccount's two
-- lifetime rollups were widened from INTEGER to BIGINT before this migration
-- was ever applied anywhere — unbounded accumulators over an account's whole
-- lifetime, and an INTEGER caps at ~$21.4M (2^31-1 cents).
--
-- Verification round 2 (7-lens campaign triage): added PAYOUT_REVERSAL (the
-- reopen/un-consume type, H1), EscrowBrandDebt + EscrowBrandDebtStatus (H4),
-- EscrowReservationReleaseEvent (release-side idempotency, M2),
-- providerEnvironment on EscrowAccount/EscrowLedgerEntry (H11),
-- outstandingDebtCents cache on EscrowAccount (H4), and every FK below
-- switched from ON DELETE CASCADE to ON DELETE RESTRICT (C3/H6) — the ledger
-- (and its debt/reservation-event siblings) must survive any parent delete.
-- None of this was ever applied anywhere either — edited in place rather
-- than as a follow-up migration, since round 1 never touched a live DB.
--
-- Verification round 3 (opus re-verifier, 2 reproduced blockers in
-- lib/escrow/debt.ts): added EscrowBrandDebt.sourceIdempotencyKey (unique) —
-- the debit-to-zero ADJUSTMENT's own ledger idempotencyKey only protected
-- the LEDGER half of recordBrandDebt; debt-row creation itself had no
-- idempotency guard, so a replayed call silently doubled the recorded
-- shortfall. Still never applied anywhere.

-- CreateEnum
CREATE TYPE "EscrowAccountStatus" AS ENUM ('ACTIVE', 'FROZEN');

-- CreateEnum
CREATE TYPE "EscrowEntryType" AS ENUM ('DEPOSIT', 'DEPOSIT_FEE', 'PAYOUT', 'PAYOUT_FEE', 'PAYOUT_REVERSAL', 'REFUND_TO_BRAND', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "EscrowReservationStatus" AS ENUM ('OPEN', 'CONSUMED', 'RELEASED');

-- CreateEnum
CREATE TYPE "EscrowBrandDebtStatus" AS ENUM ('OPEN', 'RESOLVED');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "escrowEnabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
-- NOTE: "ProviderEnvironment" is an EXISTING enum type (created by an
-- earlier migration, used by ConnectedPayoutAccount/WiseSpendReservation) —
-- reused verbatim, not redeclared here.
CREATE TABLE "EscrowAccount" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "availableCents" INTEGER NOT NULL DEFAULT 0,
    "pendingCents" INTEGER NOT NULL DEFAULT 0,
    "reservedCents" INTEGER NOT NULL DEFAULT 0,
    "lifetimeDepositedCents" BIGINT NOT NULL DEFAULT 0,
    "lifetimePaidOutCents" BIGINT NOT NULL DEFAULT 0,
    "status" "EscrowAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 0,
    "providerEnvironment" "ProviderEnvironment" NOT NULL DEFAULT 'LIVE',
    "outstandingDebtCents" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EscrowAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EscrowLedgerEntry" (
    "id" TEXT NOT NULL,
    "escrowAccountId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "type" "EscrowEntryType" NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "providerEnvironment" "ProviderEnvironment" NOT NULL DEFAULT 'LIVE',
    "balanceAfterCents" INTEGER NOT NULL,
    "refType" TEXT,
    "refId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "memo" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EscrowLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EscrowReservation" (
    "id" TEXT NOT NULL,
    "escrowAccountId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "payCycleId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "consumedCents" INTEGER NOT NULL DEFAULT 0,
    "releasedCents" INTEGER NOT NULL DEFAULT 0,
    "status" "EscrowReservationStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "EscrowReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EscrowReservationReleaseEvent" (
    "id" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "refType" TEXT,
    "refId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EscrowReservationReleaseEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EscrowBrandDebt" (
    "id" TEXT NOT NULL,
    "escrowAccountId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "sourceIdempotencyKey" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL DEFAULT 0,
    "repaidCents" INTEGER NOT NULL DEFAULT 0,
    "status" "EscrowBrandDebtStatus" NOT NULL DEFAULT 'OPEN',
    "reason" TEXT,
    "refType" TEXT,
    "refId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "EscrowBrandDebt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EscrowAccount_brandId_key" ON "EscrowAccount"("brandId");

-- CreateIndex
CREATE INDEX "EscrowAccount_status_idx" ON "EscrowAccount"("status");

-- CreateIndex
CREATE UNIQUE INDEX "EscrowLedgerEntry_idempotencyKey_key" ON "EscrowLedgerEntry"("idempotencyKey");

-- CreateIndex
CREATE INDEX "EscrowLedgerEntry_escrowAccountId_createdAt_idx" ON "EscrowLedgerEntry"("escrowAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "EscrowLedgerEntry_brandId_createdAt_idx" ON "EscrowLedgerEntry"("brandId", "createdAt");

-- CreateIndex
CREATE INDEX "EscrowLedgerEntry_refType_refId_idx" ON "EscrowLedgerEntry"("refType", "refId");

-- CreateIndex
CREATE INDEX "EscrowLedgerEntry_type_idx" ON "EscrowLedgerEntry"("type");

-- CreateIndex
CREATE UNIQUE INDEX "EscrowReservation_payCycleId_key" ON "EscrowReservation"("payCycleId");

-- CreateIndex
CREATE INDEX "EscrowReservation_escrowAccountId_status_idx" ON "EscrowReservation"("escrowAccountId", "status");

-- CreateIndex
CREATE INDEX "EscrowReservation_brandId_idx" ON "EscrowReservation"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "EscrowReservationReleaseEvent_idempotencyKey_key" ON "EscrowReservationReleaseEvent"("idempotencyKey");

-- CreateIndex
CREATE INDEX "EscrowReservationReleaseEvent_reservationId_idx" ON "EscrowReservationReleaseEvent"("reservationId");

-- CreateIndex
CREATE UNIQUE INDEX "EscrowBrandDebt_sourceIdempotencyKey_key" ON "EscrowBrandDebt"("sourceIdempotencyKey");

-- CreateIndex
CREATE INDEX "EscrowBrandDebt_escrowAccountId_status_idx" ON "EscrowBrandDebt"("escrowAccountId", "status");

-- CreateIndex
CREATE INDEX "EscrowBrandDebt_brandId_idx" ON "EscrowBrandDebt"("brandId");

-- AddForeignKey
-- Round 2 (C3/H6): RESTRICT, not CASCADE, on every FK below — the ledger and
-- its siblings must survive any parent delete.
ALTER TABLE "EscrowAccount" ADD CONSTRAINT "EscrowAccount_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscrowLedgerEntry" ADD CONSTRAINT "EscrowLedgerEntry_escrowAccountId_fkey" FOREIGN KEY ("escrowAccountId") REFERENCES "EscrowAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscrowReservation" ADD CONSTRAINT "EscrowReservation_escrowAccountId_fkey" FOREIGN KEY ("escrowAccountId") REFERENCES "EscrowAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscrowReservation" ADD CONSTRAINT "EscrowReservation_payCycleId_fkey" FOREIGN KEY ("payCycleId") REFERENCES "PayCycle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscrowReservationReleaseEvent" ADD CONSTRAINT "EscrowReservationReleaseEvent_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "EscrowReservation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscrowBrandDebt" ADD CONSTRAINT "EscrowBrandDebt_escrowAccountId_fkey" FOREIGN KEY ("escrowAccountId") REFERENCES "EscrowAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Row Level Security for the 5 new tables (REQUIRED; docs/SECURITY.md) ───
-- The catalog-wide RLS enablement in earlier migrations ran its `pg_tables
-- WHERE rowsecurity = false` scan at ITS apply time — BEFORE this migration
-- creates these tables. Without this block they would deploy with RLS
-- DISABLED and be exposed via the Supabase anon PostgREST API. Copies the
-- baseline's role-existence-guarded idiom VERBATIM (per-table EXECUTE format,
-- mirrors 20260721000000_member_status_definitions): ENABLE ROW LEVEL
-- SECURITY (the catalog-observable control) always runs for each table, while
-- the belt-and-suspenders REVOKEs are guarded on anon/authenticated existence
-- so a plain Postgres (docker/CI, a fresh non-Supabase DB) where those roles
-- are absent still replays cleanly via `migrate deploy`.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EscrowAccount');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EscrowAccount');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EscrowAccount');
  END IF;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EscrowLedgerEntry');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EscrowLedgerEntry');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EscrowLedgerEntry');
  END IF;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EscrowReservation');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EscrowReservation');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EscrowReservation');
  END IF;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EscrowReservationReleaseEvent');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EscrowReservationReleaseEvent');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EscrowReservationReleaseEvent');
  END IF;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EscrowBrandDebt');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EscrowBrandDebt');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EscrowBrandDebt');
  END IF;
END $$;
