-- Escrow epic — U3 round 2: era mutual exclusion, fee-inclusive reservation
-- sizing, frozen payout-destination digest, HELD lifecycle completion.
-- Additive-only: one new enum value (PayCycleStatus.CANCELLED) and one new
-- nullable column (PayCycle.escrowDestinationDigest). No existing column is
-- altered and no existing row's status changes.
--
-- (PG12+: ADD VALUE is allowed inside a transaction as long as the new value
-- is not referenced in the SAME transaction — this migration never does.)
--
-- NEVER run this against any DB from an agent session — it lands in
-- production via the normal deploy path only.

ALTER TYPE "PayCycleStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

-- AlterTable
ALTER TABLE "PayCycle" ADD COLUMN     "escrowDestinationDigest" TEXT;
