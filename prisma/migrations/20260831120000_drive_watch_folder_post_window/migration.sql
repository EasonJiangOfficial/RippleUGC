-- The daily posting window for a Drive watch folder: two wall-clock hours
-- (0-23, inclusive) interpreted in the folder's existing `timezone`.
-- NULL on both = the historic 09:00-21:00 seed behaviour, so every existing
-- folder schedules exactly what it schedules today.
ALTER TABLE "DriveWatchFolder" ADD COLUMN "postWindowStartHour" INTEGER;
ALTER TABLE "DriveWatchFolder" ADD COLUMN "postWindowEndHour" INTEGER;
