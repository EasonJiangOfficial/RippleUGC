-- Escrow epic — U2: deposit lifecycle (EscrowDeposit table).
-- ADDITIVE ONLY: 1 new table (EscrowDeposit), 2 new enums. No existing column
-- or table is altered. Stacks on 20260723060000_escrow_ledger_core (U1).
--
-- DEVIATION NOTE (see prisma/schema.prisma's "U2 addition" comment above the
-- model): spec §2.4 designs EscrowDeposit as part of the schema section U1
-- owns, but U1's merged migration did not include it — U2 (deposit lifecycle)
-- cannot function without a durable deposit row, so it is added here, matching
-- spec §2.4 verbatim. Flagged in the U2 build report for the integrator.
--
-- NEVER run this against any DB from an agent session — it lands in
-- production via the normal deploy path only.

-- CreateEnum
CREATE TYPE "EscrowDepositMethod" AS ENUM ('CARD', 'ACH_DEBIT', 'MANUAL_BANK');

-- CreateEnum
-- Coordinator campaign blocker C1: SETTLED_HELD is the ACH fraud-return hold
-- state — Stripe-settled but not yet reservable (see holdUntil below).
CREATE TYPE "EscrowDepositStatus" AS ENUM ('CREATED', 'PROCESSING', 'PENDING_SETTLEMENT', 'SETTLED_HELD', 'SUCCEEDED', 'FAILED', 'REVERSED');

-- CreateTable
CREATE TABLE "EscrowDeposit" (
    "id" TEXT NOT NULL,
    "escrowAccountId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "method" "EscrowDepositMethod" NOT NULL,
    "grossCents" INTEGER NOT NULL,
    "feeCents" INTEGER NOT NULL DEFAULT 0,
    "netCreditedCents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" "EscrowDepositStatus" NOT NULL DEFAULT 'CREATED',
    "stripePaymentIntentId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "availableAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "holdUntil" TIMESTAMP(3),
    "livemode" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EscrowDeposit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EscrowDeposit_stripePaymentIntentId_key" ON "EscrowDeposit"("stripePaymentIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "EscrowDeposit_idempotencyKey_key" ON "EscrowDeposit"("idempotencyKey");

-- CreateIndex
CREATE INDEX "EscrowDeposit_escrowAccountId_status_idx" ON "EscrowDeposit"("escrowAccountId", "status");

-- CreateIndex
CREATE INDEX "EscrowDeposit_status_idx" ON "EscrowDeposit"("status");

-- CreateIndex
CREATE INDEX "EscrowDeposit_brandId_createdAt_idx" ON "EscrowDeposit"("brandId", "createdAt");

-- AddForeignKey
-- Aligned with U1 round-2 hardening (C3/H6): RESTRICT, not CASCADE — a
-- deposit is part of the financial audit trail and must survive an
-- EscrowAccount delete.
ALTER TABLE "EscrowDeposit" ADD CONSTRAINT "EscrowDeposit_escrowAccountId_fkey" FOREIGN KEY ("escrowAccountId") REFERENCES "EscrowAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Row Level Security (REQUIRED; docs/SECURITY.md) ───
-- Mirrors 20260723060000_escrow_ledger_core's block verbatim for the one new
-- table here — see that migration's header comment for the full rationale
-- (catalog-driven RLS enablement in earlier migrations ran BEFORE this table
-- existed, so it must self-enable RLS or ship exposed via the anon PostgREST
-- API).
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EscrowDeposit');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EscrowDeposit');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EscrowDeposit');
  END IF;
END $$;
