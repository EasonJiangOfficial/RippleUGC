-- Scoped admin privileges (owner 2026-08-26).
--
-- A FULL admin stays `adminRole = 'ADMIN'` and is untouched by this column:
-- the default is an EMPTY array, and the full-admin code path never reads it.
-- No backfill is needed or wanted — every existing admin keeps full access.
--
-- Idempotent so the chain replays from an empty database and re-runs safely.
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "adminCapabilities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
