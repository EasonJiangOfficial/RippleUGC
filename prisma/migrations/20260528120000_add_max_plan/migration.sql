-- Add the MAX subscription tier and its default daily refresh cap.
--
-- Drift-safe:
--   - The enum value may already exist in environments where the schema was
--     applied manually, so use IF NOT EXISTS.
--   - SiteSettings may also have been patched manually, so the column add is
--     guarded with IF NOT EXISTS.

ALTER TYPE "Plan" ADD VALUE IF NOT EXISTS 'MAX';

ALTER TABLE "SiteSettings"
  ADD COLUMN IF NOT EXISTS "maxMaxRefreshes" INTEGER NOT NULL DEFAULT 5;
