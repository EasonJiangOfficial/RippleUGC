-- Hyper Credits — per-platform PREMIUM_POST pricing (owner, 2026-08-12) needs
-- a half-credit amount ("0.5 credits per platform") to be storable EXACTLY.
-- `Int`/`BigInt` cannot represent 0.5; Postgres `numeric` (Prisma `Decimal`)
-- represents it exactly, with no binary-float rounding.
--
-- SAFE: both `CreditAccount` and `CreditLedgerEntry` have ZERO rows in every
-- environment (local clone and production verified 2026-08-12) — V2 credits
-- have never shipped — so this is a pure type change with no data to convert
-- and no backfill. Do NOT re-run this reasoning as justification for a future
-- schema change against these tables once they hold real rows.
--
-- `Int -> numeric(12,2)` and `BigInt -> numeric(14,2)` are both safe,
-- automatic Postgres casts (widening), so no `USING` expression is required.
-- The extra 2 digits of scale on the lifetime rollups mirrors why escrow sizes
-- its BigInt accumulators larger than the balance columns they roll up.

ALTER TABLE "CreditAccount"
  ALTER COLUMN "balanceCredits" TYPE DECIMAL(12,2),
  ALTER COLUMN "balanceCredits" SET DEFAULT 0,
  ALTER COLUMN "lifetimeGrantedCredits" TYPE DECIMAL(14,2),
  ALTER COLUMN "lifetimeGrantedCredits" SET DEFAULT 0,
  ALTER COLUMN "lifetimeSpentCredits" TYPE DECIMAL(14,2),
  ALTER COLUMN "lifetimeSpentCredits" SET DEFAULT 0;

ALTER TABLE "CreditLedgerEntry"
  ALTER COLUMN "amountCredits" TYPE DECIMAL(12,2),
  ALTER COLUMN "balanceAfterCredits" TYPE DECIMAL(12,2);

-- The existing CHECK constraints (CreditAccount_balance_nonneg on
-- balanceCredits >= 0, and the CreditLedgerEntry sign-per-type constraint on
-- amountCredits) compare fine against numeric and need no change.
