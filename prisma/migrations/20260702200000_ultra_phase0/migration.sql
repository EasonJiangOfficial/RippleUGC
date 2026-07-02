-- ULTRA managed tier — Phase 0 (docs/plans/ultra-managed-tier.md).
-- Enum values only ADDED here, never used in this migration (PG12+ rule).
ALTER TYPE "Plan" ADD VALUE 'ULTRA' BEFORE 'ADMIN';
ALTER TYPE "AccountRole" ADD VALUE 'VA';

CREATE TYPE "UltraApplicationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'WAITLISTED');

-- Creator -> assigned brand grouping (SetNull: deleting a brand never deletes creators).
ALTER TABLE "User" ADD COLUMN "brandId" TEXT;
ALTER TABLE "User" ADD CONSTRAINT "User_brandId_fkey"
  FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "User_brandId_idx" ON "User"("brandId");

-- Script-drop provenance marker (deficit counting + planner chip).
ALTER TABLE "ScheduledPost" ADD COLUMN "ultraScriptDroppedAt" TIMESTAMP(3);

-- ULTRA two-folder Drive flow (watch READY only; raw is metadata-only).
ALTER TABLE "DriveWatchFolder" ADD COLUMN "rawFolderId" TEXT;
ALTER TABLE "DriveWatchFolder" ADD COLUMN "rawFolderName" TEXT;
ALTER TABLE "DriveWatchFolder" ADD COLUMN "readyFolderId" TEXT;
ALTER TABLE "DriveWatchFolder" ADD COLUMN "readyFolderName" TEXT;

CREATE TABLE "UltraApplication" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "UltraApplicationStatus" NOT NULL DEFAULT 'PENDING',
    "notes" TEXT,
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedByAdminId" TEXT,
    CONSTRAINT "UltraApplication_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "UltraApplication_userId_key" ON "UltraApplication"("userId");
CREATE INDEX "UltraApplication_status_appliedAt_idx" ON "UltraApplication"("status", "appliedAt");
ALTER TABLE "UltraApplication" ADD CONSTRAINT "UltraApplication_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "VaAssignment" (
    "id" TEXT NOT NULL,
    "vaUserId" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VaAssignment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "VaAssignment_creatorUserId_key" ON "VaAssignment"("creatorUserId");
CREATE INDEX "VaAssignment_vaUserId_idx" ON "VaAssignment"("vaUserId");
ALTER TABLE "VaAssignment" ADD CONSTRAINT "VaAssignment_vaUserId_fkey"
  FOREIGN KEY ("vaUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VaAssignment" ADD CONSTRAINT "VaAssignment_creatorUserId_fkey"
  FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "VaInvite" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "vaEmail" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VaInvite_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "VaInvite_token_key" ON "VaInvite"("token");
CREATE INDEX "VaInvite_creatorUserId_idx" ON "VaInvite"("creatorUserId");
ALTER TABLE "VaInvite" ADD CONSTRAINT "VaInvite_creatorUserId_fkey"
  FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS lockdown: new public tables ship locked (only the service-role
-- connection reads them) — matches the 2026-06-30 RLS re-enable sweep (#504).
ALTER TABLE "UltraApplication" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "VaAssignment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "VaInvite" ENABLE ROW LEVEL SECURITY;
