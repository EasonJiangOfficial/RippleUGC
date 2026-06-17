-- Sapient "Video Feedback" brain-response scans.
CREATE TABLE "SapientScan" (
  "id" TEXT NOT NULL,
  "scanId" TEXT,
  "userId" TEXT NOT NULL,
  "model" TEXT NOT NULL DEFAULT 'mary',
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "source" TEXT NOT NULL,
  "sourceId" TEXT,
  "videoUrl" TEXT NOT NULL,
  "title" TEXT,
  "overallScore" INTEGER,
  "grade" TEXT,
  "durationSec" INTEGER,
  "summary" TEXT,
  "timeline" JSONB,
  "moments" JSONB,
  "viewOutlookTier" TEXT,
  "viewOutlookLeaning" TEXT,
  "engagementScore" INTEGER,
  "buyIntentScore" INTEGER,
  "persuasionScore" INTEGER,
  "insights" JSONB,
  "calibrationVersion" TEXT,
  "costCents" INTEGER NOT NULL DEFAULT 0,
  "errorMessage" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "SapientScan_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SapientScan_scanId_key" ON "SapientScan"("scanId");
CREATE INDEX "SapientScan_userId_createdAt_idx" ON "SapientScan"("userId", "createdAt");
CREATE INDEX "SapientScan_status_idx" ON "SapientScan"("status");

ALTER TABLE "SapientScan"
  ADD CONSTRAINT "SapientScan_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
