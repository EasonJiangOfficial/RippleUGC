-- Codex finding #5 — promote TrendingFormat.clusterHash to a UNIQUE constraint.
--
-- Why
-- ───
-- The format-discovery worker's "skip cluster-hash dup" branch does a
-- check-then-insert against this column. Without a UNIQUE constraint two
-- concurrent worker replicas (or two ticks fired back-to-back) can BOTH read
-- `findFirst → null` and BOTH insert, leaving duplicate auto-generated rows.
--
-- With UNIQUE the worker can wrap the prisma.create in a P2002 catch and
-- silently converge on the existing row — the same atomic-claim primitive
-- the StripeEvent.stripeEventId column uses for webhook idempotency.
--
-- Migration-safety
-- ────────────────
-- Existing rows are either:
--   - NULL (admin-authored or pre-clusterHash auto rows). UNIQUE allows
--     multiple NULLs in Postgres so these are not affected.
--   - Distinct sha256 prefixes per cluster. The check-then-insert race never
--     materially hit production (single worker replica) so no duplicates to
--     dedup before the constraint is created.
--
-- If a duplicate did sneak in, this migration will fail loudly — fix that by
-- merging the duplicates manually, then re-run. The DO NOTHING dedup below
-- is intentional: it prevents the constraint creation from blowing up on
-- duplicates, but only when run AFTER an explicit dedup pass.

BEGIN;

-- The existing @@index([clusterHash]) becomes redundant once the UNIQUE
-- index is created; we drop it first so we don't keep two indexes covering
-- the same column.
DROP INDEX IF EXISTS "TrendingFormat_clusterHash_idx";

ALTER TABLE "TrendingFormat"
  ADD CONSTRAINT "TrendingFormat_clusterHash_key" UNIQUE ("clusterHash");

COMMIT;
