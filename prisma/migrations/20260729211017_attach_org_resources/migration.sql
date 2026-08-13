-- RENAMED + MADE IDEMPOTENT (2026-07-29). Read this before editing.
--
-- This migration was originally committed as `20260729164333_attach_org_resources`
-- (PR #1166). Its FKs REFERENCE "OrgResource", which is created by
-- `20260729211016_org_resources` (PR #1165) — but 164333 sorts LEXICOGRAPHICALLY
-- BEFORE 211016, and `prisma migrate deploy` applies migrations in directory-name
-- order. The committed chain therefore could not replay from an empty database: it
-- died with `P3018 / 42P01 relation "OrgResource" does not exist`, which broke
-- `integration/global-setup.ts` (the integration suite's bootstrap), every
-- shadow-database operation (so `prisma migrate dev` could not author ANY new
-- migration: `P3006 / P1014`), and any clean-room/DR rebuild from the chain. That
-- contradicts the empty-replay invariant the 2026-07-17 baseline exists to protect
-- (see prisma/migrations/README.md).
--
-- The directory was renamed to 211017 so it sorts AFTER 211016. Production had
-- ALREADY applied both migrations (in the correct real-time order, because #1165
-- merged first), so prod's `_prisma_migrations` still holds a finished row under the
-- OLD name `20260729164333_attach_org_resources` whose directory no longer exists.
-- `migrate deploy` is forward-only and ignores recorded rows that have no local
-- directory (verified against a prod-shaped replica), so it sees 211017 as a new
-- pending migration and RE-RUNS this file against a database where every object
-- already exists.
--
-- ==> EVERY STATEMENT BELOW MUST THEREFORE BE IDEMPOTENT. <==
--
-- That is what makes the fix safe with NO manual production command: on prod every
-- statement no-ops and a fresh row is recorded for 211017; on an empty database the
-- statements do the real work, now in the correct order. Do not reintroduce a bare
-- `CREATE TABLE` / `CREATE INDEX` / `ADD CONSTRAINT` here.

-- CreateTable
CREATE TABLE IF NOT EXISTS "LessonOrgResource" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LessonOrgResource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "RoadmapStepOrgResource" (
    "id" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoadmapStepOrgResource_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LessonOrgResource_lessonId_idx" ON "LessonOrgResource"("lessonId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LessonOrgResource_resourceId_idx" ON "LessonOrgResource"("resourceId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "LessonOrgResource_lessonId_resourceId_key" ON "LessonOrgResource"("lessonId", "resourceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RoadmapStepOrgResource_stepId_idx" ON "RoadmapStepOrgResource"("stepId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RoadmapStepOrgResource_resourceId_idx" ON "RoadmapStepOrgResource"("resourceId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "RoadmapStepOrgResource_stepId_resourceId_key" ON "RoadmapStepOrgResource"("stepId", "resourceId");

-- AddForeignKey (x4) — Postgres has no `ADD CONSTRAINT IF NOT EXISTS`, so each is
-- guarded on pg_constraint. Matched on (conname, conrelid) because constraint names
-- are unique per TABLE, not per schema. to_regclass (not ::regclass) so a missing
-- table yields NULL instead of raising.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'LessonOrgResource_lessonId_fkey'
      AND conrelid = to_regclass('public."LessonOrgResource"')
  ) THEN
    ALTER TABLE "LessonOrgResource" ADD CONSTRAINT "LessonOrgResource_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'LessonOrgResource_resourceId_fkey'
      AND conrelid = to_regclass('public."LessonOrgResource"')
  ) THEN
    ALTER TABLE "LessonOrgResource" ADD CONSTRAINT "LessonOrgResource_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "OrgResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'RoadmapStepOrgResource_stepId_fkey'
      AND conrelid = to_regclass('public."RoadmapStepOrgResource"')
  ) THEN
    ALTER TABLE "RoadmapStepOrgResource" ADD CONSTRAINT "RoadmapStepOrgResource_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "RoadmapStep"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'RoadmapStepOrgResource_resourceId_fkey'
      AND conrelid = to_regclass('public."RoadmapStepOrgResource"')
  ) THEN
    ALTER TABLE "RoadmapStepOrgResource" ADD CONSTRAINT "RoadmapStepOrgResource_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "OrgResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- RLS (post-baseline tables must enable in the same migration — see docs/SECURITY.md)
-- Already idempotent: ENABLE ROW LEVEL SECURITY on an RLS-enabled table is a no-op,
-- and REVOKE of a privilege that is not held is a no-op.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'LessonOrgResource');
  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'RoadmapStepOrgResource');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'LessonOrgResource');
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'RoadmapStepOrgResource');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'LessonOrgResource');
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'RoadmapStepOrgResource');
  END IF;
END $$;
