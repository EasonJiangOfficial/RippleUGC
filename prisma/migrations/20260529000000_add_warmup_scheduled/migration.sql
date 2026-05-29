-- Migration: add warmupScheduled flag to ScheduledPost
-- Tracks whether warmup jobs were actually enqueued for a post.
-- Default false so all existing posts start with the button hidden.
ALTER TABLE "ScheduledPost" ADD COLUMN "warmupScheduled" BOOLEAN NOT NULL DEFAULT false;
