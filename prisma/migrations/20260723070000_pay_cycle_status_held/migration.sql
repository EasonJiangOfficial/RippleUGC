-- Escrow epic — U3: cycle-close reservation + HELD gating.
-- Additive-only: one new enum value on the EXISTING PayCycleStatus enum. No
-- table/column is added or altered, and no existing row's status changes —
-- a legacy (non-escrow) brand's cycles can never be assigned this value, so
-- this migration is a pure no-op for every brand until U3's closePayCycle
-- escrow-branch (gated on User.escrowEnabled, default false) is exercised.
--
-- (PG12+: ADD VALUE is allowed inside a transaction as long as the new value
-- is not referenced in the SAME transaction — this migration never does.)
--
-- NEVER run this against any DB from an agent session — it lands in
-- production via the normal deploy path only.

ALTER TYPE "PayCycleStatus" ADD VALUE IF NOT EXISTS 'HELD';
