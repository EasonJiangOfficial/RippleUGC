-- Stable cluster-hash dedup for format discovery — post-mortem #5
-- codex revision.
--
-- Why
-- ───
-- The previous dedup layer compared cluster centroid embeddings via cosine
-- similarity (and an alternative "round the centroid to 3 decimals and hash"
-- proposal was rejected: OpenAI does NOT guarantee determinism on
-- text-embedding-3-small, so the same input can produce slightly different
-- floating-point outputs across calls — and floating-point fragmentation
-- across hundreds of dimensions means the rounded hash differs every time).
--
-- Instead, we identify a cluster by the SORTED list of its member video IDs.
-- Two runs that surface the same members (in any order, modulo membership)
-- produce the SAME hash, so the worker can short-circuit BEFORE the LLM
-- naming call. A run that picks even one different member yields a fresh
-- hash and goes through the full naming pipeline.
--
-- 16 bytes (32 hex chars) of sha256 is plenty for our scale: birthday-collision
-- probability is <1 in 10^18 even with millions of clusters.
--
-- Additive + drift-safe
-- ─────────────────────
-- Column is nullable. Existing rows have NULL; they don't dedup via this
-- layer (centroid cosine + member overlap still apply) but new rows will
-- carry a hash that the discovery worker will look up on each run.

BEGIN;

ALTER TABLE "TrendingFormat"
  ADD COLUMN IF NOT EXISTS "clusterHash" VARCHAR(64);

CREATE INDEX IF NOT EXISTS "TrendingFormat_clusterHash_idx"
  ON "TrendingFormat"("clusterHash");

COMMIT;
