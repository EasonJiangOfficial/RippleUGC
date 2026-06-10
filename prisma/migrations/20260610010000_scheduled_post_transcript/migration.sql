-- "Transcribe my video" (creator post detail page): Deepgram transcript of
-- the post's own uploaded video, produced on demand via
-- POST /api/posts/[id]/transcribe. `transcribedAt` records when it was
-- produced (drives the UI's "Re-transcribe" footer).
-- Additive + nullable + drift-safe (IF NOT EXISTS) — roll-forward only.

ALTER TABLE "ScheduledPost" ADD COLUMN IF NOT EXISTS "transcript" TEXT;
ALTER TABLE "ScheduledPost" ADD COLUMN IF NOT EXISTS "transcribedAt" TIMESTAMP(3);
