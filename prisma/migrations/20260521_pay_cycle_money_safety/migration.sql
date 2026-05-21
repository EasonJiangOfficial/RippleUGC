-- Architecture audit P0-3 / P1-10: pay-cycle money-safety constraints.
--
-- 1. PARTIAL UNIQUE on Payment(payCycleId, creatorId) WHERE payCycleId IS NOT
--    NULL. closePayCycle previously did findFirst-then-create — not atomic, so
--    two concurrent closes (or a retry) could both insert a duplicate Payment
--    for the same cycle/creator (real money). A partial unique blocks this at
--    the DB level; legacy ad-hoc Payments (payCycleId NULL) are unaffected,
--    and NULL=NULL semantics that a plain unique would mishandle are sidestepped.
--    Prisma cannot express partial uniques, so this is raw SQL.
--
-- 2. UNIQUE on PayCycle(campaignId, periodStart) — autoCreatePayCycles read the
--    latest cycle then created with no constraint, so two scheduler runs could
--    create duplicate overlapping cycles for the same campaign/period.
--
-- Pre-flight (verified 2026-05-21 against prod): zero existing duplicate
-- (payCycleId, creatorId) Payment groups and zero duplicate
-- (campaignId, periodStart) PayCycle groups — both constraints apply cleanly.

-- A defensive guard: abort the migration if duplicates somehow exist, rather
-- than failing with an opaque index-build error.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "Payment"
    WHERE "payCycleId" IS NOT NULL
    GROUP BY "payCycleId", "creatorId"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate (payCycleId, creatorId) Payment rows exist — resolve before applying the unique constraint';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "PayCycle"
    GROUP BY "campaignId", "periodStart"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate (campaignId, periodStart) PayCycle rows exist — resolve before applying the unique constraint';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "Payment_payCycleId_creatorId_key"
  ON "Payment"("payCycleId", "creatorId")
  WHERE "payCycleId" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "PayCycle_campaignId_periodStart_key"
  ON "PayCycle"("campaignId", "periodStart");
