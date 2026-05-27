-- Tiered metric refresh — adds `lastMetricSyncAt` to PublicCreatorVideo so the
-- new worker (worker/popular-creator-metric-refresh.ts) can pick the next
-- batch of stale videos by ORDER BY lastMetricSyncAt ASC.
--
-- Why tiered (post-mortem #4 codex revision)
-- ──────────────────────────────────────────
-- A naive "refresh every video in the last 90 days, daily" approach would burn
-- ~80k API calls per day at our current corpus size — well beyond any platform
-- rate limit and an order of magnitude over what we need.
--
-- Instead the worker uses three tiers:
--   tier 1: videos posted in the last 14 days → refresh daily
--   tier 2: videos posted in the last 30 days → refresh every 3 days
--   tier 3: videos posted in the last 90 days → refresh every 7 days
--
-- Each tier picks rows where `lastMetricSyncAt < now() - tierInterval`
-- ORDER BY `lastMetricSyncAt ASC`, capped at METRIC_REFRESH_DAILY_CAP (default
-- 1000) per run. The ASC ordering + the index below makes the cursor-driven
-- selection O(log n).
--
-- Additive + drift-safe
-- ─────────────────────
-- The column is nullable; existing rows default to NULL, which the worker
-- treats as "never synced — pick first" (the natural sort order semantics
-- with NULLS FIRST in PostgreSQL). The `postedAt` index supplements existing
-- queries that filter by recency.

BEGIN;

ALTER TABLE "PublicCreatorVideo"
  ADD COLUMN IF NOT EXISTS "lastMetricSyncAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "PublicCreatorVideo_lastMetricSyncAt_idx"
  ON "PublicCreatorVideo"("lastMetricSyncAt");

CREATE INDEX IF NOT EXISTS "PublicCreatorVideo_postedAt_idx"
  ON "PublicCreatorVideo"("postedAt");

COMMIT;
