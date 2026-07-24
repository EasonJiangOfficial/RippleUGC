-- Rolling maturity settlement: a closing pay cycle now progressively settles the
-- prior cycles' still-open maturity windows in waves (partial waves while the
-- window is open, a final settle once it ends). Purely ADDITIVE — one new
-- nullable column, no rewrite of any existing row, no enum change, no index or
-- constraint change. The PARTIAL settlement status and the multi-wave escrow
-- reservation growth need no DDL (status is a String column; the reservation is
-- grown in place). Timestamp sorts after 20260724090000_maturity_payment_dispatch.
-- DO NOT run against a DB — deploy is out-of-band.

-- PayCycleMaturityPayment.escrowBacked: per-payment escrow provenance marker.
-- TRUE when the top-up was funded from the brand's escrow reservation at the
-- moment it was materialised, FALSE when paid off-escrow. NULL for every row
-- that pre-dates rolling settlement — the dispatch path falls back to probing
-- the settlement's reservation for those (fail-open, backward compatible). A
-- plain nullable column add on an existing table needs no RLS block (RLS is
-- already enabled on the table and inherited by the new column).
ALTER TABLE "PayCycleMaturityPayment" ADD COLUMN "escrowBacked" BOOLEAN;
