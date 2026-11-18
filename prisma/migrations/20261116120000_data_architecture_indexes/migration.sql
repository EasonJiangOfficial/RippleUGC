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
-- that table wait. `prisma migrate deploy` sends this whole file as one
-- multi-statement query, so Postgres runs the seven statements as ONE
-- transaction and every lock is held until it commits, not until its own build
-- ends. A table locked early therefore waits for every build after it.
-- Production, 2026-11-18, scan-and-sort proxy: about 7.6 s for all seven with a
-- cold cache (PublicCreatorVideo 5.5 s, TrendVideo 1.7 s, the other five 0.4 s),
-- about 0.15 s warm. The lock ends at COMMIT, before `next build` starts.
--
-- So THE ORDER BELOW IS THE LOCK SCHEDULE, and a test pins it
-- (prisma/__tests__/data-architecture-indexes-migration.test.ts). The largest
-- worker-only tables go first and the publish tables last: "ScheduledPost" and
-- "PostTarget" are write-locked for their own few milliseconds, not for the
-- seconds the big builds take, so a publish claim (a Prisma interactive
-- transaction with the 5 s default timeout) does not expire behind it. The order
-- also takes TrendVideo before TrendVideoMetric and ScheduledPost before
-- PostTarget, the order the app's nested creates write in, so those pairs cannot
-- form a lock cycle with the app.
--
-- To avoid the wait entirely, apply
-- prisma/manual/20261116120000_data_architecture_indexes.sql BEFORE this
-- migration reaches production: it builds the same seven indexes CONCURRENTLY.
-- Every statement below then skips its build, but it still takes and releases
-- each SHARE lock (Postgres locks the table before it checks the name), so the
-- migration still waits behind any open writer, for milliseconds. This file
-- stays the safe path for a database that never ran the manual file (a new
-- clone, a QA lane, a restore). It cannot hold the concurrent form: Postgres
-- refuses CONCURRENTLY inside a transaction block (see prisma/manual/README.md).
--
-- No CREATE TABLE here, so the post-baseline RLS guard does not apply.

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PublicCreatorVideo_createdAt_id_idx" ON "PublicCreatorVideo"("createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrendVideo_createdAt_id_idx" ON "TrendVideo"("createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrendVideoMetric_capturedAt_idx" ON "TrendVideoMetric"("capturedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Notification_type_idx" ON "Notification"("type");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "UnifiedVideo_videoId_idx" ON "UnifiedVideo"("videoId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ScheduledPost_status_videoId_idx" ON "ScheduledPost"("status", "videoId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PostTarget_status_idx" ON "PostTarget"("status");
