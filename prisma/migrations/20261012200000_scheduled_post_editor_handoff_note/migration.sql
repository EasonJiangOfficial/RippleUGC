-- Creator note from a non-pool editor hand-off. Nullable, no default, no backfill.
ALTER TABLE "ScheduledPost" ADD COLUMN IF NOT EXISTS "editorHandOffNote" TEXT;
