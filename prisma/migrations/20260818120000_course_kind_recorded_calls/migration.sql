-- Recorded calls is a Course TWIN: the same Course / CourseModule / Lesson tables,
-- split by a new "kind" discriminator, so the upload, transcode, playback and
-- progress stack is shared instead of forked. Recorded calls skip the
-- watch-to-the-end finish gate (lib/community/course-kind.ts).
--
-- STRICTLY ADDITIVE. Nothing is dropped, renamed or retyped:
--   1. a new enum type,
--   2. one new NOT NULL column with DEFAULT 'COURSE',
--   3. one new secondary index.
--
-- Safe against a live database with existing rows: the DEFAULT gives every
-- pre-existing Course row kind = 'COURSE', which is exactly what those rows
-- already mean, so no backfill and no behaviour change for anything shipped
-- before this migration. Recorded-calls collections only exist once a leader
-- creates one with kind = 'RECORDED_CALLS'.
--
-- WRITTEN, NOT APPLIED — deploy is out-of-band (see prisma/migrations/README.md).

-- CreateEnum
CREATE TYPE "CourseKind" AS ENUM ('COURSE', 'RECORDED_CALLS');

-- AlterTable
ALTER TABLE "Course" ADD COLUMN     "kind" "CourseKind" NOT NULL DEFAULT 'COURSE';

-- CreateIndex
CREATE INDEX "Course_brandId_kind_idx" ON "Course"("brandId", "kind");
