-- Add timestamps to PostTarget.
--
-- Drift-safe because some environments/scripts already assume these fields
-- exist. Existing rows get the current timestamp as the baseline.

ALTER TABLE "PostTarget"
  ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
