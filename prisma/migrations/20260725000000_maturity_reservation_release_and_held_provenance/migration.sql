-- Escrow maturity integrity: (1) a release path for leftover maturity
-- reservations, (2) provenance on HELD maturity settlements.
--
-- Purely ADDITIVE. One new table, two new NULLABLE columns on an existing
-- table, no data backfill, no change to any existing column's type or
-- nullability, no destructive statement.
--
-- NO BACKFILL, DELIBERATELY. `PayCycleMaturitySettlement.heldReason` is left
-- NULL on every pre-existing row. NULL is the designed "unknown provenance"
-- state, and it is the only honest value available: the reason a historical row
-- was held was never persisted anywhere on the row (it lived only in a
-- transient WARN alert), so any backfilled value would be a guess. Guessing
-- wrong is not cosmetic here — it would tell an operator to top up a brand
-- balance when the account actually needs an owner UNFREEZE. Consumers render
-- NULL as "unknown" (see describeMaturityHeldReason).
--
-- Measured against production before writing this migration: 0
-- EscrowMaturityReservation rows, 0 PayCycleMaturitySettlement rows, 0
-- EscrowAccount rows — the escrow subsystem has never run. So there is nothing
-- to backfill today in any case, and this migration touches no live money row.

-- CreateTable
CREATE TABLE "EscrowMaturityReservationReleaseEvent" (
    "id" TEXT NOT NULL,
    "maturityReservationId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "refType" TEXT,
    "refId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EscrowMaturityReservationReleaseEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EscrowMaturityReservationReleaseEvent_idempotencyKey_key"
    ON "EscrowMaturityReservationReleaseEvent"("idempotencyKey");

-- CreateIndex
CREATE INDEX "EscrowMaturityReservationReleaseEvent_maturityReservationId_idx"
    ON "EscrowMaturityReservationReleaseEvent"("maturityReservationId");

-- AddForeignKey
ALTER TABLE "EscrowMaturityReservationReleaseEvent"
    ADD CONSTRAINT "EscrowMaturityReservationReleaseEvent_maturityReservationId_fkey"
    FOREIGN KEY ("maturityReservationId") REFERENCES "EscrowMaturityReservation"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable — HELD provenance (both NULLABLE, no default, no backfill).
ALTER TABLE "PayCycleMaturitySettlement" ADD COLUMN "heldReason" TEXT;
ALTER TABLE "PayCycleMaturitySettlement" ADD COLUMN "heldAt" TIMESTAMP(3);

-- Row Level Security — MANDATORY for every table created after the
-- 20260717000000 baseline (docs/SECURITY.md §"New tables MUST get RLS";
-- enforced by prisma/__tests__/rls-new-table-guard.test.ts). The baseline's
-- catalog-driven scan ran at ITS apply time and cannot cover a table created
-- later, so without this the table would deploy RLS-DISABLED and be readable —
-- and writable — through the Supabase anon PostgREST API.
--
-- This table is the idempotency ledger for escrow RELEASES. An unauthenticated
-- writer who could insert a row here would make a genuine release look like an
-- already-applied replay (releaseEscrowMaturityReservationInTx short-circuits
-- on an existing idempotencyKey), stranding brand funds as permanently
-- reserved; deleting rows would let the same release be applied twice, double
-- crediting availableCents. Both are money-integrity failures.
--
-- No policies are created, which is deliberate: RLS with zero policies denies
-- everything to non-superuser/non-owner roles. The app and worker connect as
-- the table owner and bypass RLS, which is exactly the access this needs.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EscrowMaturityReservationReleaseEvent');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EscrowMaturityReservationReleaseEvent'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EscrowMaturityReservationReleaseEvent'); END IF;
END $$;
