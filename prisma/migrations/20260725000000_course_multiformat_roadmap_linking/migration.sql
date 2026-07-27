-- Multi-format lessons + explicit finish + multi-lesson roadmap links + manual
-- roadmap ordering (owner 2026-07-24).
--
-- ADDITIVE ONLY. Nothing is dropped and nothing is made NOT NULL without a
-- default, so the PREVIOUS deployment keeps working verbatim if Vercel rolls
-- back: "Lesson"."contentType" and "RoadmapStep"."lessonId" both survive this
-- migration untouched (see the schema comments on each). They are read by the
-- rolled-back code and are scheduled for removal in a follow-up PR only once no
-- rollback target reads them.

-- ---------------------------------------------------------------------------
-- 1. LessonProgress."maxPositionSec" — the monotonic playhead high-water mark.
-- ---------------------------------------------------------------------------
-- Completion is now EXPLICIT (the member presses Finish); "did the video reach
-- the end" is a SEPARATE question, answered by this column. It must be distinct
-- from "lastPositionSec" because that one moves BACKWARDS when the member
-- scrubs back — gating Finish on it would make the button vanish after a rewind.
--
-- Backfilled from lastPositionSec so no member loses ground they had already
-- covered. (Measured on production 2026-07-24: LessonProgress has 0 rows, so
-- this UPDATE touches nothing today. It is written to be correct regardless.)
ALTER TABLE "LessonProgress" ADD COLUMN "maxPositionSec" INTEGER NOT NULL DEFAULT 0;

UPDATE "LessonProgress"
   SET "maxPositionSec" = GREATEST("lastPositionSec", 0)
 WHERE "lastPositionSec" > 0;

-- NOTE on existing completions: "watchedAt" is NOT touched here. Its meaning
-- narrows from "auto-set at >=90%" to "the member pressed Finish", but every row
-- that already has it stays finished forever, because finish state is READ from
-- the column and never recomputed from watch progress.

-- ---------------------------------------------------------------------------
-- 2. RoadmapStepLesson — a LESSON step may require MANY lessons.
-- ---------------------------------------------------------------------------
CREATE TABLE "RoadmapStepLesson" (
    "id" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoadmapStepLesson_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RoadmapStepLesson_stepId_lessonId_key" ON "RoadmapStepLesson"("stepId", "lessonId");
CREATE INDEX "RoadmapStepLesson_stepId_idx" ON "RoadmapStepLesson"("stepId");
CREATE INDEX "RoadmapStepLesson_lessonId_idx" ON "RoadmapStepLesson"("lessonId");

-- Deleting the STEP cascades its links away (meaningless without the step).
ALTER TABLE "RoadmapStepLesson"
  ADD CONSTRAINT "RoadmapStepLesson_stepId_fkey"
  FOREIGN KEY ("stepId") REFERENCES "RoadmapStep"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Deleting the LESSON cascades ONLY THIS JOIN ROW. The roadmap step SURVIVES
-- with one fewer requirement — mirroring the long-standing SetNull semantics on
-- RoadmapStep.lessonId / RoadmapStep.moduleId, where deleting the target has
-- never been allowed to delete a leader's roadmap step. The application
-- recomputes affected steps after a lesson delete so that members who have
-- already finished the REMAINING lessons are not stranded on a step that can
-- no longer ever complete.
ALTER TABLE "RoadmapStepLesson"
  ADD CONSTRAINT "RoadmapStepLesson_lessonId_fkey"
  FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row Level Security — MANDATORY for every table created after the
-- 20260717000000 baseline (docs/SECURITY.md §"New tables MUST get RLS";
-- enforced by prisma/__tests__/rls-new-table-guard.test.ts). The baseline's
-- catalog-driven scan ran at ITS apply time and cannot cover a table created
-- later, so without this the join table would deploy RLS-DISABLED and be
-- readable — and WRITABLE — through the Supabase anon PostgREST API. Writable
-- is the sharp edge here: an unauthenticated writer could attach arbitrary
-- lessons to any community's roadmap steps, or detach them to mass-complete
-- steps for every member.
--
-- No policies are created, which is deliberate: RLS with zero policies denies
-- everything to non-superuser/non-owner roles. The app and worker connect as
-- the table owner and bypass RLS, which is exactly the access this needs.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'RoadmapStepLesson');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'RoadmapStepLesson'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'RoadmapStepLesson'); END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Backfill the single-lesson links into the join table.
-- ---------------------------------------------------------------------------
-- EVERY step that currently points at a lesson gets exactly one join row —
-- deliberately NOT filtered on kind='LESSON'. A step carrying a lessonId while
-- holding some other kind is already inconsistent, and silently dropping its
-- link here would destroy the only record of it; the app reads links only on
-- LESSON steps anyway, so an extra row is inert rather than harmful.
--
-- ON CONFLICT DO NOTHING makes this race-proof against the unique index, and the
-- md5-derived id below makes it idempotent rather than merely conflict-tolerant.
-- (Measured on production 2026-07-24: 0 of 14 RoadmapStep rows have a lessonId
-- and 0 are kind=LESSON, so this INSERT selects nothing today. It is written to
-- be correct regardless — and needs no batching at this size.)
INSERT INTO "RoadmapStepLesson" ("id", "stepId", "lessonId", "sortOrder", "createdAt")
SELECT
  -- Deterministic, collision-free id derived from the pair (md5 of stepId:lessonId).
  -- Re-running the backfill produces the SAME id, so it is idempotent rather
  -- than merely conflict-tolerant.
  'rsl_' || md5(s."id" || ':' || s."lessonId"),
  s."id",
  s."lessonId",
  0,
  CURRENT_TIMESTAMP
FROM "RoadmapStep" s
WHERE s."lessonId" IS NOT NULL
ON CONFLICT ("stepId", "lessonId") DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. Make "sortOrder" the authoritative WITHIN-WEEK order, order-preservingly.
-- ---------------------------------------------------------------------------
-- The owner asked to drag roadmap items into a manual order. That is impossible
-- while the display sort is [week, dueDayOffset, sortOrder]: any drag that
-- crosses a due-day boundary is silently overridden by dueDayOffset on the next
-- read. So the app's sort becomes [week, sortOrder], and dueDayOffset keeps its
-- one real job — the DEADLINE that drives due dates, reminders and status.
--
-- Switching the sort key would RESHUFFLE existing roadmaps (sortOrder was only
-- ever an append counter). This UPDATE prevents that: it rewrites sortOrder to a
-- dense 0..n-1 sequence in each roadmap's CURRENT visible order, so the very
-- first render after deploy is byte-identical to the last render before it.
-- Ties are broken by "id" so the numbering is deterministic.
--
-- Roadmap-wide (not per-week) numbering: a globally increasing sequence
-- restricted to any single week is still correctly ordered, and it keeps the
-- reorder endpoint's "send the FULL order" contract trivially total.
-- (Production 2026-07-24: 14 steps across 1 roadmap.)
WITH ordered AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "roadmapId"
      ORDER BY "week" ASC, "dueDayOffset" ASC, "sortOrder" ASC, "id" ASC
    ) - 1 AS "newSortOrder"
  FROM "RoadmapStep"
)
UPDATE "RoadmapStep" s
   SET "sortOrder" = o."newSortOrder"
  FROM ordered o
 WHERE s."id" = o."id"
   AND s."sortOrder" IS DISTINCT FROM o."newSortOrder";

-- ---------------------------------------------------------------------------
-- 5. Deprecation markers, visible to anyone reading the DB directly.
-- ---------------------------------------------------------------------------
COMMENT ON COLUMN "Lesson"."contentType" IS
  'DEPRECATED 2026-07-24: lessons carry any combination of video/pdf/text. No application code reads or writes this. Kept for rollback safety; drop in a follow-up.';
COMMENT ON COLUMN "RoadmapStep"."lessonId" IS
  'DEPRECATED 2026-07-24: superseded by RoadmapStepLesson (a step may require many lessons). Backfilled into that table by this migration. Kept for rollback safety; drop in a follow-up.';
COMMENT ON COLUMN "LessonProgress"."watchedAt" IS
  'Set when the member explicitly presses Finish. Rows written by the pre-2026-07-24 >=90% auto-complete keep their value and stay finished.';
