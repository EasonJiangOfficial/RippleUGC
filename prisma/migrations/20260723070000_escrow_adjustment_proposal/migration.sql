-- Escrow epic — U6 fast-follow (H12, second half): the second-approver
-- workflow for a manual adjustment the break-glass path (lib/escrow/adjust.ts)
-- refuses to post directly (over ESCROW_MAX_ADJUSTMENT_CENTS, or a positive
-- ADJUSTMENT on a FROZEN account of any magnitude), plus the same queue used
-- to gate unfreezing an account with outstanding brand debt. ADDITIVE ONLY:
-- 2 new enums + 1 new table, one new FK to the existing EscrowAccount table.
-- Nothing outside lib/escrow/proposal.ts + the app/api/admin/escrow/*
-- proposal routes reads or writes this table — zero behavior change for
-- every existing brand. See lib/escrow/proposal.ts for the full contract.
--
-- NEVER run this against any DB from an agent session — it lands in
-- production via the normal deploy path only.

-- CreateEnum
CREATE TYPE "EscrowAdjustmentProposalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "EscrowAdjustmentProposalAction" AS ENUM ('ADJUSTMENT', 'UNFREEZE');

-- CreateTable
CREATE TABLE "EscrowAdjustmentProposal" (
    "id" TEXT NOT NULL,
    "escrowAccountId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "action" "EscrowAdjustmentProposalAction" NOT NULL DEFAULT 'ADJUSTMENT',
    "amountCents" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "proposedByUserId" TEXT NOT NULL,
    "approvedByUserId" TEXT,
    "status" "EscrowAdjustmentProposalStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "EscrowAdjustmentProposal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EscrowAdjustmentProposal_escrowAccountId_status_idx" ON "EscrowAdjustmentProposal"("escrowAccountId", "status");

-- CreateIndex
CREATE INDEX "EscrowAdjustmentProposal_brandId_idx" ON "EscrowAdjustmentProposal"("brandId");

-- CreateIndex
CREATE INDEX "EscrowAdjustmentProposal_status_createdAt_idx" ON "EscrowAdjustmentProposal"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "EscrowAdjustmentProposal" ADD CONSTRAINT "EscrowAdjustmentProposal_escrowAccountId_fkey" FOREIGN KEY ("escrowAccountId") REFERENCES "EscrowAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Row Level Security for the new table (REQUIRED; docs/SECURITY.md) ───
-- Mirrors 20260723060000_escrow_ledger_core's per-table block VERBATIM in
-- structure — the catalog-wide RLS enablement in earlier migrations ran its
-- `pg_tables WHERE rowsecurity = false` scan BEFORE this migration creates
-- this table, so without this block it would deploy with RLS DISABLED and
-- be exposed via the Supabase anon PostgREST API.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EscrowAdjustmentProposal');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EscrowAdjustmentProposal');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EscrowAdjustmentProposal');
  END IF;
END $$;
