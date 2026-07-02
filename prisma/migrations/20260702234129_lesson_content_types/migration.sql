-- Lessons can be a video, an uploaded PDF, or written text (owner 2026-07-02).
CREATE TYPE "LessonContentType" AS ENUM ('VIDEO', 'PDF', 'TEXT');

ALTER TABLE "Lesson" ADD COLUMN "contentType" "LessonContentType" NOT NULL DEFAULT 'VIDEO';
ALTER TABLE "Lesson" ADD COLUMN "pdfPath" TEXT;
ALTER TABLE "Lesson" ADD COLUMN "textContent" TEXT;
