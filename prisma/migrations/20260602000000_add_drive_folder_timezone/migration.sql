-- Store the IANA timezone (e.g. "America/New_York") the Drive watch folder's
-- custom-time slots and start time are expressed in, captured from the
-- creator's browser when they save the folder. The worker interprets the
-- "HH:MM" slots in this zone so "9:00 AM" schedules at the creator's local
-- 9am rather than 09:00 in the worker process timezone (UTC).
--
-- Nullable: existing folders keep the prior UTC interpretation until they are
-- re-saved (which captures the browser timezone), so no backfill is required.
ALTER TABLE "DriveWatchFolder" ADD COLUMN "timezone" TEXT;
