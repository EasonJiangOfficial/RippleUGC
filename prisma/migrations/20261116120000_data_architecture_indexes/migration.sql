-- Seven read indexes from the 2026-11-16 data-architecture audit
-- (docs/perf/DATA-ARCHITECTURE-AUDIT-2026-11-16.md). Additive only: no table,
-- no column, no data change, nothing dropped. Each statement is IF NOT EXISTS,
-- so a replay succeeds and a database that already holds an index skips it.
--
-- Why each one exists (production figures, read-only, 2026-11-16):
--   PostTarget(status)             three 60s publish-recovery sweeps read all
--                                  12,142 rows to find 0 to 35 of them
--                                  (818,442 sequential scans).
--   ScheduledPost(status, videoId) the 60s publish sweeps want "SCHEDULED with
--                                  a video": 15 rows, read through 3,462.
--   UnifiedVideo(videoId)          a foreign key with no index: every Video
--                                  delete and the clip-retention sweep scanned
--                                  14,686 rows.
--   Notification(type)             the daily-target reminder reads one type.
--   TrendVideoMetric(capturedAt)   the hourly freshness watchdog reads the
--                                  newest sample (it read all 47,694 rows).
--   TrendVideo(createdAt, id)      } the Inspiration "Videos" tab orders by
--   PublicCreatorVideo(createdAt, id) } these; each page sorted the whole table.
--
-- The lock. A plain CREATE INDEX takes a SHARE lock: reads continue, writes to
-- that table wait until the build ends. Five of these tables are under 5 MB and
-- build in milliseconds. "TrendVideo" (28 MB) and "PublicCreatorVideo" (90 MB,
-- 61,031 rows) take seconds, and workers write to both all day. To avoid that
-- wait, apply prisma/manual/20261116120000_data_architecture_indexes.sql BEFORE
-- this migration reaches production: it builds the same seven indexes
-- CONCURRENTLY, and every statement below then finds its index and does nothing.
-- This file stays the safe path for a database that never ran the manual file
-- (a new clone, a QA lane, a restore). It cannot hold the concurrent form:
-- `prisma migrate deploy` runs this file as one multi-statement transaction and
-- Postgres refuses the concurrent form there (see prisma/manual/README.md).
--
-- No CREATE TABLE here, so the post-baseline RLS guard does not apply.

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PostTarget_status_idx" ON "PostTarget"("status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ScheduledPost_status_videoId_idx" ON "ScheduledPost"("status", "videoId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "UnifiedVideo_videoId_idx" ON "UnifiedVideo"("videoId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Notification_type_idx" ON "Notification"("type");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrendVideoMetric_capturedAt_idx" ON "TrendVideoMetric"("capturedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrendVideo_createdAt_id_idx" ON "TrendVideo"("createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PublicCreatorVideo_createdAt_id_idx" ON "PublicCreatorVideo"("createdAt" DESC, "id" DESC);
