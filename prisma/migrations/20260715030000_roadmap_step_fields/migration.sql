-- Typed input fields on TODO/MODULE roadmap steps (owner feature: "require
-- them to enter information... assign to personal information"). FORBIDDEN on
-- LESSON steps (auto-completes with zero input — required fields would be
-- unsatisfiable); enforced app-side at 3 layers (builder UI, server 400, the
-- completion choke point), not by a DB constraint (Postgres can't CHECK a
-- sibling table's `kind`).
CREATE TYPE "RoadmapStepFieldType" AS ENUM ('TEXT', 'NUMBER', 'URL', 'PHONE', 'EMAIL');

-- v1 wired auto-fill targets are BrandMembership columns ONLY (community-
-- scoped personal info) — NEVER User.email (the next-auth login identity).
CREATE TYPE "RoadmapStepFieldMapping" AS ENUM ('NONE', 'PORTFOLIO_URL', 'PHONE');

CREATE TABLE "RoadmapStepField" (
    "id" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "type" "RoadmapStepFieldType" NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "mapping" "RoadmapStepFieldMapping" NOT NULL DEFAULT 'NONE',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoadmapStepField_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RoadmapStepField_stepId_idx" ON "RoadmapStepField"("stepId");

CREATE TABLE "RoadmapStepFieldResponse" (
    "id" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoadmapStepFieldResponse_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RoadmapStepFieldResponse_fieldId_userId_key" ON "RoadmapStepFieldResponse"("fieldId", "userId");

CREATE INDEX "RoadmapStepFieldResponse_userId_idx" ON "RoadmapStepFieldResponse"("userId");

ALTER TABLE "RoadmapStepField" ADD CONSTRAINT "RoadmapStepField_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "RoadmapStep"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RoadmapStepFieldResponse" ADD CONSTRAINT "RoadmapStepFieldResponse_fieldId_fkey" FOREIGN KEY ("fieldId") REFERENCES "RoadmapStepField"("id") ON DELETE CASCADE ON UPDATE CASCADE;
