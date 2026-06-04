-- Backfill DriveWatchFolder.timezone for legacy folders saved before the
-- timezone column shipped (20260602000000_add_drive_folder_timezone).
--
-- Those rows have timezone = NULL, so the worker interpreted their custom-time
-- slots in the worker process zone (UTC on Railway) instead of the creator's
-- local time — e.g. a Melbourne creator's "09:00" fired at 09:00 UTC (= 19:00
-- Melbourne). For any user who has ANOTHER watch folder WITH a known timezone,
-- that is a reliable, non-guessing signal for their zone, so copy it onto their
-- null-timezone folders (most-recently-updated wins if several differ).
--
-- Users with no other folder (no signal) are left NULL on purpose — the client
-- auto-heals them with the real browser timezone the next time the Drive folder
-- settings are opened/saved. Idempotent: only touches NULL rows.
UPDATE "DriveWatchFolder" AS target
SET "timezone" = src."timezone"
FROM (
  SELECT DISTINCT ON ("userId") "userId", "timezone"
  FROM "DriveWatchFolder"
  WHERE "timezone" IS NOT NULL
  ORDER BY "userId", "updatedAt" DESC
) AS src
WHERE target."timezone" IS NULL
  AND target."userId" = src."userId";
