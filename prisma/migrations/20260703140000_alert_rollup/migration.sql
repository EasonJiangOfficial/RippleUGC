-- Phase C bug-detection: anomaly/spike/outage detector.
--
-- AlertRollup: hourly rollup of SystemAlert occurrences. One row per
-- (hourBucket, fingerprint). runAlertRollup (every ~5 min) folds each open
-- alert's delta occurrences into the current UTC hour bucket; runAnomalyCheck
-- (every ~10 min) reads these to compute per-source baselines and fire
-- INFLUX / SPIKE / OUTAGE anomalies through recordAlert (so they inherit the
-- existing dedup / throttle / redact / digest pipeline). Carries only
-- source/code/counts — no PII or earnings.
--
-- lastRolledCount: the rollup cursor on SystemAlert. Nullable, additions-only.
-- The per-tick delta is (occurrenceCount - lastRolledCount); advancing it makes
-- the rollup idempotent (a re-run adds 0). NULL = never rolled yet.

CREATE TABLE "AlertRollup" (
    "id" TEXT NOT NULL,
    "hourBucket" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "code" TEXT,
    "fingerprint" TEXT,
    "count" INTEGER NOT NULL DEFAULT 0,
    "distinctUsers" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AlertRollup_pkey" PRIMARY KEY ("id")
);

-- Upsert target for the per-bucket increment. NULL fingerprints are distinct in
-- Postgres unique indexes, but in practice every rolled alert has a fingerprint.
CREATE UNIQUE INDEX "AlertRollup_hourBucket_fingerprint_key" ON "AlertRollup"("hourBucket", "fingerprint");
CREATE INDEX "AlertRollup_source_hourBucket_idx" ON "AlertRollup"("source", "hourBucket");
CREATE INDEX "AlertRollup_hourBucket_idx" ON "AlertRollup"("hourBucket");

-- Rollup cursor on SystemAlert (additions-only, nullable).
ALTER TABLE "SystemAlert" ADD COLUMN "lastRolledCount" INTEGER;

-- Lock the new table down to match the public-schema RLS pattern
-- (20260630000000_enable_rls_all_public_tables_v3): the schema-level USAGE
-- revoke already blocks anon/authenticated, but enabling per-table RLS +
-- revoking grants is defence-in-depth. The Prisma `postgres` owner bypasses
-- RLS, so the app is unaffected.
ALTER TABLE "AlertRollup" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "AlertRollup" FROM anon, authenticated;
