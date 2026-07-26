-- TrendingFormat.lastTrendingAt — "when was this format last CONFIRMED to be
-- trending", the signal the public Inspiration page's Week/Month recency
-- filter reads.
--
-- WHY: the filter previously admitted a format only when one of its EXAMPLE
-- VIDEOS had been posted inside the window. Exemplars are picked for how well
-- they illustrate a format, not for how fresh they are, so the two diverge —
-- on 2026-07-26 production had 0 example videos posted in the last 7 days
-- across all 35 published formats while the discovery worker had published a
-- brand-new format the previous day. "Week" was empty and technically honest,
-- but it was measuring example-clip age, not format trendiness.
--
-- `discoveredAt` alone could not carry this: it is immutable first-discovery
-- provenance (and NULL for the 6 admin-authored formats), so a format whose
-- cluster re-surfaces every day would keep its original date forever and drop
-- out of "Week" permanently. `updatedAt` could not carry it either — any
-- write bumps it, including admin edits and the clusterMemberCount bump.
-- worker/format-discover.ts now re-stamps THIS column on every cluster-hash
-- re-surface.
--
-- STRICTLY ADDITIVE: one nullable column, no constraint, no index, no default.
-- Existing rows are backfilled to COALESCE("discoveredAt", "createdAt") so the
-- column reads uniformly from day one — but the backfill is a convenience,
-- NOT load-bearing: readers COALESCE through the same fallback chain
-- (lib/inspiration/trending-formats.ts), so a NULL is always resolvable.
-- Bounded: the table holds tens of rows, so the UPDATE rewrites nothing of
-- consequence and takes no meaningful lock.
--
-- NEVER run against a live DB by this unit — validated with `prisma validate`
-- + `prisma generate` only. Vercel's build runs `prisma migrate deploy`.

-- AlterTable
ALTER TABLE "TrendingFormat" ADD COLUMN     "lastTrendingAt" TIMESTAMP(3);

-- Backfill: every existing format's best-known "last confirmed trending"
-- instant is its discovery time, falling back to row creation for the
-- admin-authored rows that have no discoveredAt.
UPDATE "TrendingFormat"
   SET "lastTrendingAt" = COALESCE("discoveredAt", "createdAt")
 WHERE "lastTrendingAt" IS NULL;
