-- ULTRA RAW-upload auto-populate: the footage-ready signal.
--
-- Two ADDITIVE nullable columns that let a creator's RAW Drive upload
-- auto-populate the Ripple editor pool (owner directive: Ultra creators film +
-- upload to Drive RAW; the platform must surface that to editors without the
-- creator touching the app):
--
--   DriveWatchFolder.rawCursorAt  — high-water `createdTime` of RAW files already
--     seen by the metadata-only RAW poll. A RAW file with createdTime > cursor is
--     "new" and triggers the creator's footage-ready mint/stamp/notify; then the
--     cursor advances. Null = never polled → the first poll treats every RAW file
--     as new. RAW stays metadata-only — this cursor NEVER causes a download/import.
--
--   EditTask.footageReadyAt — the instant RAW footage was first detected for this
--     task's creator. Set ONCE (null→now) while the task is AVAILABLE or CLAIMED;
--     a re-poll never overwrites it; DONE/SUBMITTED/VOID tasks are never stamped.
--     Powers the "footage ready" editor-queue badge + footage-first sort.
--
-- ADDITIVE-ONLY: new NULLABLE columns, no DEFAULT, no backfill. Existing rows
-- read null (rawCursorAt → first poll processes all; footageReadyAt → no badge),
-- and heal on the next poll. NO destructive change, NO DROP, NO RENAME, NO data
-- precondition — no pre-deploy scan required. RLS grants are table-scoped and
-- already cover the new columns. Drift-safe (IF NOT EXISTS) — roll-forward only.

ALTER TABLE "DriveWatchFolder"
  ADD COLUMN IF NOT EXISTS "rawCursorAt" TIMESTAMP(3);

ALTER TABLE "EditTask"
  ADD COLUMN IF NOT EXISTS "footageReadyAt" TIMESTAMP(3);
