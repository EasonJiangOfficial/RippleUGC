-- Capacity early-warning: daily provider-usage snapshots for runway projection.
-- Additive + drift-safe (IF NOT EXISTS guards) — roll-forward only.

CREATE TABLE IF NOT EXISTS "UsageSnapshot" (
  "id"         TEXT NOT NULL,
  "day"        TEXT NOT NULL,
  "provider"   TEXT NOT NULL,
  "metric"     TEXT NOT NULL,
  "value"      DOUBLE PRECISION,
  "limit"      DOUBLE PRECISION,
  "pct"        DOUBLE PRECISION,
  "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UsageSnapshot_pkey" PRIMARY KEY ("id")
);

-- Idempotency key: one row per (day, provider, metric) so a same-day cron retry
-- upserts rather than duplicating.
CREATE UNIQUE INDEX IF NOT EXISTS "UsageSnapshot_day_provider_metric_key"
  ON "UsageSnapshot"("day", "provider", "metric");

CREATE INDEX IF NOT EXISTS "UsageSnapshot_provider_day_idx"
  ON "UsageSnapshot"("provider", "day");

CREATE INDEX IF NOT EXISTS "UsageSnapshot_capturedAt_idx"
  ON "UsageSnapshot"("capturedAt");
