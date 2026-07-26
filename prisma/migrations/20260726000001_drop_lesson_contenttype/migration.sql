-- Drop the deprecated `Lesson.contentType` column and the `LessonContentType`
-- enum (owner 2026-07-24/2026-07-26, #71 PR 2/2).
--
-- A lesson is no longer ONE of video/PDF/text — it may carry any combination
-- of video + PDF + text simultaneously. Presence has been derived from the
-- content columns themselves (`lessonHasContent()` and the hasVideo/hasPdf/
-- hasText projections in lib/community/courses.ts) since
-- 20260725000000_course_multiformat_roadmap_linking; no application code has
-- read or written this column since. That migration deliberately kept the
-- column (and its NOT NULL DEFAULT 'VIDEO') for Vercel-rollback safety. #1064
-- (2026-07-25) closed that rollback window, and ten-plus PRs have merged
-- since, so this is the follow-up drop.
--
-- Pre-flight (read-only, production, 2026-07-26): 35 lessons total (34 VIDEO,
-- 1 TEXT). 24 of them have videoPath, pdfPath AND textContent all NULL — i.e.
-- empty lessons where contentType recorded only the author's intent. Since
-- the UI derives content from the columns, an empty lesson renders
-- identically with or without the discriminator, so this loses an intent
-- label and no content. Reviewed and accepted by the owner.
--
-- IF EXISTS on every statement makes this idempotent against a partially
-- applied or re-run migration. Order matters: the column (which depends on
-- the type) must be dropped before the type itself.
ALTER TABLE "Lesson" DROP COLUMN IF EXISTS "contentType";

DROP TYPE IF EXISTS "LessonContentType";
