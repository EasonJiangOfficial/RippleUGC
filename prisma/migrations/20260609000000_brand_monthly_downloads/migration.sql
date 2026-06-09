-- Brand cost-per-download input: one brand-entered download count per calendar
-- month, used to compute "Cost per download = Total Paid ÷ downloads".
-- Additive + drift-safe (IF NOT EXISTS guards) — roll-forward only.

CREATE TABLE IF NOT EXISTS "BrandMonthlyDownloads" (
  "id"        TEXT NOT NULL,
  "brandId"   TEXT NOT NULL,
  "year"      INTEGER NOT NULL,
  "month"     INTEGER NOT NULL,
  "downloads" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BrandMonthlyDownloads_pkey" PRIMARY KEY ("id")
);

-- One row per (brand, year, month) so a same-month re-entry upserts in place.
CREATE UNIQUE INDEX IF NOT EXISTS "BrandMonthlyDownloads_brandId_year_month_key"
  ON "BrandMonthlyDownloads"("brandId", "year", "month");

CREATE INDEX IF NOT EXISTS "BrandMonthlyDownloads_brandId_idx"
  ON "BrandMonthlyDownloads"("brandId");

-- FK to the brand (guarded — re-running won't error). Cascade so deleting a
-- brand removes its download rows.
DO $$ BEGIN
  ALTER TABLE "BrandMonthlyDownloads"
    ADD CONSTRAINT "BrandMonthlyDownloads_brandId_fkey"
    FOREIGN KEY ("brandId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
