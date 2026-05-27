-- Enqueue-on-completion chain trigger — post-mortem #8 codex revision.
--
-- Why a batch table beats BullMQ `drained`
-- ────────────────────────────────────────
-- The original plan to listen for `drained` on the enrich queue was rejected:
-- `drained` only signals that the WAITING set is empty — it doesn't account
-- for jobs that are still ACTIVE, and on a multi-replica setup it can fire on
-- one replica while another is still processing. Listening for it would
-- trigger format-discovery too early.
--
-- Instead, every daily enrichment batch gets one row keyed by date string.
-- The daily-sync worker upserts the row with the NEW video IDs (appended to
-- `expectedVideoIds`) BEFORE enqueueing enrich jobs. The enrich worker, after
-- EACH job resolution, appends the video ID to either `completedVideoIds`
-- (success) or `terminalVideoIds` (un-enrichable / quota / persistent fail).
--
-- When `completed + terminal >= expected` AND `formatDiscoveryTriggered = false`,
-- the enrich worker flips the flag atomically and enqueues format-discovery.
-- The single atomic flip false → true ensures the trigger fires EXACTLY ONCE
-- across all replicas even when two workers resolve their last batch jobs
-- in the same millisecond — only the UPDATE whose WHERE clause `false`
-- matches succeeds.
--
-- Schema notes
-- ────────────
--   * `date` is the unique key (YYYY-MM-DD UTC). One row per day.
--   * `expectedVideoIds` / `completedVideoIds` / `terminalVideoIds` are JSON
--     `string[]` arrays. JSON keeps the schema simple and avoids a separate
--     join table for a transient daily record.
--   * `formatDiscoveryTriggered` is the once-only gate.
--   * `completedAt` is set when the worker fires the trigger; null while the
--     batch is in flight.
--   * Index on (formatDiscoveryTriggered, startedAt) supports the admin
--     "which batches are still in flight?" diagnostic query.

BEGIN;

CREATE TABLE IF NOT EXISTS "EnrichmentBatchRun" (
  "id"                       TEXT NOT NULL,
  "date"                     TEXT NOT NULL,
  "expectedVideoIds"         JSONB NOT NULL,
  "completedVideoIds"        JSONB NOT NULL DEFAULT '[]'::jsonb,
  "terminalVideoIds"         JSONB NOT NULL DEFAULT '[]'::jsonb,
  "formatDiscoveryTriggered" BOOLEAN NOT NULL DEFAULT false,
  "startedAt"                TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt"              TIMESTAMP(3),

  CONSTRAINT "EnrichmentBatchRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EnrichmentBatchRun_date_key"
  ON "EnrichmentBatchRun"("date");

CREATE INDEX IF NOT EXISTS "EnrichmentBatchRun_formatDiscoveryTriggered_startedAt_idx"
  ON "EnrichmentBatchRun"("formatDiscoveryTriggered", "startedAt");

COMMIT;
