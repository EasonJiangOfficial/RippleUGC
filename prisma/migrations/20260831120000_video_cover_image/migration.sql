-- Creator-chosen cover for a published video.
-- Both columns are nullable and default NULL, so every existing row keeps
-- today's behaviour: no cover fields are sent and the platform picks its own
-- frame. The two are mutually exclusive at the application layer.
ALTER TABLE "Video" ADD COLUMN "coverImagePath" TEXT;
ALTER TABLE "Video" ADD COLUMN "coverFrameMs" INTEGER;
