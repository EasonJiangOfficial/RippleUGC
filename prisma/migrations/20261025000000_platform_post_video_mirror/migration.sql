-- Coach slideout inline playback of imported posts (owner 2026-10-25, "Yes,
-- fetch and save (Recommended)"): the S3 mirror bookkeeping the inspiration
-- tables already carry, now on "PlatformPost". Additive only: three nullable
-- columns, no default, no backfill, no index, IF NOT EXISTS so a replay in any
-- order succeeds. Written only by the mirror worker (source PLATFORM_POST).

-- AlterTable
ALTER TABLE "PlatformPost" ADD COLUMN IF NOT EXISTS "mirroredVideoKey" TEXT,
ADD COLUMN IF NOT EXISTS "mirroredVideoAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "videoMirrorAttemptedAt" TIMESTAMP(3);
