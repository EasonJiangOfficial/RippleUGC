-- Make "every thumbnail lives on OUR storage" auditable instead of best-effort.
--
-- Purely ADDITIVE — four new NULLABLE columns, no default, no backfill, no
-- rewrite of any existing row (every existing row gets NULL, which is the
-- correct and truthful value: we do not know that those rows were mirrored).
-- On PostgreSQL 11+ `ADD COLUMN <nullable, no default>` is a metadata-only
-- catalog change, so this does not rewrite these (large) tables and does not
-- hold a long lock. Timestamp sorts after
-- 20260724100000_trending_format_example_media_url. DO NOT run against a DB —
-- deploy is out-of-band (`prisma migrate deploy` runs in the Vercel production
-- build and the Railway release command, both BEFORE the new code serves, so
-- the column exists by the time anything writes it).
--
-- Why: lib/inspiration/thumbnail-mirror.ts mirrors expiring Instagram/TikTok
-- CDN thumbnails onto our own S3/CDN at ingest. It is best-effort by design —
-- a storage or CDN hiccup must never abort a 50-video creator sync — but
-- until now EVERY failure path returned the original ephemeral URL, which the
-- caller then persisted as if the mirror had succeeded. Nothing recorded that
-- the row was never actually mirrored, so the only way to find those rows was
-- to notice the blank tile in the UI after the signature expired (typically
-- hours later). These columns are stamped ONLY on a confirmed-durable write
-- (see `thumbnailMirrorFields` / `platformPostThumbnailFields`), which turns
-- that invisible failure into a one-query sweep:
--
--   SELECT id FROM "TrendVideo"
--    WHERE "thumbnailUrl" IS NOT NULL AND "thumbnailMirroredAt" IS NULL;
--
-- No index: this is an infrequent ops/backfill sweep over tables the existing
-- backfill already scans with unindexed LIKE predicates
-- (scripts/backfill-thumbnail-mirror.ts), so a seq scan is the status quo and
-- an index would add write cost on hot sync paths for no read benefit.
ALTER TABLE "PlatformPost" ADD COLUMN "thumbnailMirroredAt" TIMESTAMP(3);
ALTER TABLE "PublicCreatorVideo" ADD COLUMN "thumbnailMirroredAt" TIMESTAMP(3);
ALTER TABLE "TrendingFormatExampleVideo" ADD COLUMN "thumbnailMirroredAt" TIMESTAMP(3);
ALTER TABLE "TrendVideo" ADD COLUMN "thumbnailMirroredAt" TIMESTAMP(3);
