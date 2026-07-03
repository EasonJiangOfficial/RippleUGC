-- Attach a whole COURSE MODULE to a roadmap step (a "complete this module" step),
-- alongside the existing single-lesson link. Fully additive + optional: a step
-- links a lesson (kind LESSON) OR a module (kind MODULE) OR neither (kind TODO).
--
-- onDelete SET NULL mirrors the lesson link exactly — deleting the module (or its
-- course) just unlinks the roadmap step, it never deletes the step or its member
-- progress. Existing rows keep moduleId = NULL and behave exactly as before.

-- New step kind for a module-linked step. Idempotent + never used within this
-- migration (Postgres forbids using a freshly-added enum value in the same
-- transaction that adds it), so this is safe alongside the DDL below.
ALTER TYPE "RoadmapStepKind" ADD VALUE IF NOT EXISTS 'MODULE';

-- Optional module link. Nullable, no default → existing rows stay NULL.
ALTER TABLE "RoadmapStep" ADD COLUMN "moduleId" TEXT;

CREATE INDEX "RoadmapStep_moduleId_idx" ON "RoadmapStep"("moduleId");

ALTER TABLE "RoadmapStep" ADD CONSTRAINT "RoadmapStep_moduleId_fkey" FOREIGN KEY ("moduleId") REFERENCES "CourseModule"("id") ON DELETE SET NULL ON UPDATE CASCADE;
