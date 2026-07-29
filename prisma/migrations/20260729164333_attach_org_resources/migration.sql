-- CreateTable
CREATE TABLE "LessonOrgResource" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LessonOrgResource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoadmapStepOrgResource" (
    "id" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoadmapStepOrgResource_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LessonOrgResource_lessonId_idx" ON "LessonOrgResource"("lessonId");

-- CreateIndex
CREATE INDEX "LessonOrgResource_resourceId_idx" ON "LessonOrgResource"("resourceId");

-- CreateIndex
CREATE UNIQUE INDEX "LessonOrgResource_lessonId_resourceId_key" ON "LessonOrgResource"("lessonId", "resourceId");

-- CreateIndex
CREATE INDEX "RoadmapStepOrgResource_stepId_idx" ON "RoadmapStepOrgResource"("stepId");

-- CreateIndex
CREATE INDEX "RoadmapStepOrgResource_resourceId_idx" ON "RoadmapStepOrgResource"("resourceId");

-- CreateIndex
CREATE UNIQUE INDEX "RoadmapStepOrgResource_stepId_resourceId_key" ON "RoadmapStepOrgResource"("stepId", "resourceId");

-- AddForeignKey
ALTER TABLE "LessonOrgResource" ADD CONSTRAINT "LessonOrgResource_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonOrgResource" ADD CONSTRAINT "LessonOrgResource_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "OrgResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoadmapStepOrgResource" ADD CONSTRAINT "RoadmapStepOrgResource_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "RoadmapStep"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoadmapStepOrgResource" ADD CONSTRAINT "RoadmapStepOrgResource_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "OrgResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS (post-baseline tables must enable in the same migration — see docs/SECURITY.md)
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
