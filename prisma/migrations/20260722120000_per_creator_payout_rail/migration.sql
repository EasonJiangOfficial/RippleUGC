-- Per-creator payout rail (Stripe Connect or Wise per creator, split-lane cycle close).
-- All changes additive except the PayoutDispatch unique widening (documented below).

-- 1) MIXED cycle route: a single close can activate BOTH the Connect and Wise lanes.
--    (PG12+: ADD VALUE is allowed inside a transaction as long as the new value is
--    not used in the same transaction — this migration never references it.)
ALTER TYPE "PayCyclePayoutRoute" ADD VALUE IF NOT EXISTS 'MIXED';

-- 2) Per brand<->creator payout-rail override. NULL = inherit User.brandPayoutMethod.
ALTER TABLE "BrandMembership" ADD COLUMN "payoutRailOverride" "BrandPayoutMethod";

-- 3) Frozen close-time per-payment rail. Stamped ONCE inside the close tx; never
--    mutated by any lane change (mirrors wiseEligibleAtClose). NULL for legacy rows.
ALTER TABLE "Payment" ADD COLUMN "railAtClose" "PayCyclePayoutRoute";

-- 4) Outbox: one dispatch intent per cycle PER LANE. The old payCycleId-unique index
--    encoded the single-rail assumption (exactly one lane per close); a MIXED close
--    writes one CONNECT and one WISE_BATCH intent. Widening (payCycleId) ->
--    (payCycleId, route) preserves every existing row (each old row keeps a unique
--    payCycleId, so the widened key cannot collide) and keeps single-rail closes at
--    exactly one row.
DROP INDEX "PayoutDispatch_payCycleId_key";
CREATE UNIQUE INDEX "PayoutDispatch_payCycleId_route_key" ON "PayoutDispatch"("payCycleId", "route");

-- 5) Per-creator "Auto payout" toggle (owner addition): brand-level default on User
--    (TRUE = back-compat: existing brands keep auto-paying) + per-creator override
--    on BrandMembership (NULL = inherit). Effective FALSE routes the creator's
--    payment to the manual bucket BEFORE any rail prerequisite gating.
ALTER TABLE "User" ADD COLUMN "brandAutoPayoutEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "BrandMembership" ADD COLUMN "autoPayoutOverride" BOOLEAN;
