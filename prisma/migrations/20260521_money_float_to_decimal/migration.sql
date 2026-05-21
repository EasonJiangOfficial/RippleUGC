-- Architecture audit P1-8: monetary columns were Prisma `Float`
-- (Postgres `double precision`) — unsafe for money. JS-float rounding
-- (0.1 + 0.2) accumulates in pay arithmetic and the `existing.amount !==
-- entry.totalPay` idempotency check in closePayCycle could spuriously fire.
--
-- This migration converts every monetary column to `decimal(12,2)`.
-- Non-money numeric columns (view/like counts, durationSec) are deliberately
-- left untouched.
--
-- `USING <col>::decimal(12,2)` round-trips existing double-precision values
-- into the new exact type; (12,2) gives 10 integer digits + 2 cents — far
-- beyond any realistic UGC payout. Metadata-only on column type plus a value
-- cast; safe to run online for the row counts involved here.

ALTER TABLE "Campaign"
  ALTER COLUMN "paymentPerVideo" TYPE decimal(12,2)
  USING "paymentPerVideo"::decimal(12,2);

ALTER TABLE "PlatformPost"
  ALTER COLUMN "paymentPerVideoSnapshot" TYPE decimal(12,2)
  USING "paymentPerVideoSnapshot"::decimal(12,2);

ALTER TABLE "PlatformPost"
  ALTER COLUMN "manualEarningsOverride" TYPE decimal(12,2)
  USING "manualEarningsOverride"::decimal(12,2);

ALTER TABLE "Payment"
  ALTER COLUMN "amount" TYPE decimal(12,2)
  USING "amount"::decimal(12,2);

ALTER TABLE "PayCycle"
  ALTER COLUMN "totalAmount" TYPE decimal(12,2)
  USING "totalAmount"::decimal(12,2);

ALTER TABLE "PayCycle"
  ALTER COLUMN "totalAmount" SET DEFAULT 0;

ALTER TABLE "PayCycleEntry"
  ALTER COLUMN "basePay" TYPE decimal(12,2)
  USING "basePay"::decimal(12,2);

ALTER TABLE "PayCycleEntry"
  ALTER COLUMN "basePay" SET DEFAULT 0;

ALTER TABLE "PayCycleEntry"
  ALTER COLUMN "bonusPay" TYPE decimal(12,2)
  USING "bonusPay"::decimal(12,2);

ALTER TABLE "PayCycleEntry"
  ALTER COLUMN "bonusPay" SET DEFAULT 0;

ALTER TABLE "PayCycleEntry"
  ALTER COLUMN "totalPay" TYPE decimal(12,2)
  USING "totalPay"::decimal(12,2);

ALTER TABLE "PayCycleEntry"
  ALTER COLUMN "totalPay" SET DEFAULT 0;

ALTER TABLE "SiteSettings"
  ALTER COLUMN "brandSeatPriceUsd" TYPE decimal(12,2)
  USING "brandSeatPriceUsd"::decimal(12,2);

ALTER TABLE "SiteSettings"
  ALTER COLUMN "brandSeatPriceUsd" SET DEFAULT 49;
