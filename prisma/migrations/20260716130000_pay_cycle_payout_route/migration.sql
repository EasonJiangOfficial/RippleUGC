-- Fix-round I (I-3): DURABLE payout route on PayCycle.
--
-- `provider=WISE` on a Payment is NOT unique proof a cycle was closed as a Wise batch: a
-- definitively FAILED manual Wise payout is also FAILED+provider=WISE, and the recovery
-- PATCH keeps provider=WISE when it re-PENDINGs the row. Gating the Wise retry endpoint on
-- the presence of provider=WISE PENDING rows therefore let a historical MANUAL cycle be
-- re-driven as a batch. Persist the route the cycle was CLOSED as, and gate the retry on
-- payoutRoute === 'WISE_BATCH' instead of inferring it from a Payment's provider.
--
-- ADDITIVE + nullable, no default, no back-fill: every existing/closed cycle stays NULL and
-- the retry endpoint treats NULL as "not a Wise batch" (fail-closed). No RLS change — a new
-- column inherits the table's existing row policies (mirrors the PayCycleFunding fee-breakdown
-- and User.brandPayoutMethod additive migrations).

-- Enum first (idempotent guard so a re-run on a partially-applied DB is safe).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PayCyclePayoutRoute') THEN
    CREATE TYPE "PayCyclePayoutRoute" AS ENUM ('CONNECT', 'WISE_BATCH', 'LEGACY_MANUAL');
  END IF;
END$$;

-- Nullable, no default: pre-I cycles are NULL and the retry gate fails closed on NULL.
ALTER TABLE "PayCycle" ADD COLUMN IF NOT EXISTS "payoutRoute" "PayCyclePayoutRoute";
