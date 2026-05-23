-- Real-time portfolio generation log stream + structured failure context.
-- Strictly additive: new table + new NULLABLE columns. No existing column
-- definitions are altered (drift-safe; satisfies the additive-only rule).

-- ─── 1. PortfolioJob: structured failure context (nullable) ─────────────────
ALTER TABLE "PortfolioJob"
  ADD COLUMN IF NOT EXISTS "errorPhase"   TEXT,
  ADD COLUMN IF NOT EXISTS "errorContext" JSONB;

-- ─── 2. PortfolioJobLog: one row per Claude-CLI line + phase markers ────────
CREATE TABLE IF NOT EXISTS "PortfolioJobLog" (
  "id"             TEXT NOT NULL,
  "portfolioJobId" TEXT NOT NULL,
  "timestamp"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "level"          TEXT NOT NULL,
  "message"        TEXT NOT NULL,

  CONSTRAINT "PortfolioJobLog_pkey" PRIMARY KEY ("id")
);

-- Cascade delete with the parent job (which itself cascades from Portfolio).
-- Wrapped in a DO block so a re-run (or an already-applied state) does not
-- error on "constraint already exists" — keeps the migration idempotent
-- alongside the IF NOT EXISTS table create above.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'PortfolioJobLog_portfolioJobId_fkey'
  ) THEN
    ALTER TABLE "PortfolioJobLog"
      ADD CONSTRAINT "PortfolioJobLog_portfolioJobId_fkey"
        FOREIGN KEY ("portfolioJobId") REFERENCES "PortfolioJob"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END$$;

CREATE INDEX IF NOT EXISTS "PortfolioJobLog_portfolioJobId_idx"
  ON "PortfolioJobLog" ("portfolioJobId");

CREATE INDEX IF NOT EXISTS "PortfolioJobLog_timestamp_idx"
  ON "PortfolioJobLog" ("timestamp");

-- Composite — the polling query orders chronologically within a single job.
CREATE INDEX IF NOT EXISTS "PortfolioJobLog_portfolioJobId_timestamp_idx"
  ON "PortfolioJobLog" ("portfolioJobId", "timestamp");
