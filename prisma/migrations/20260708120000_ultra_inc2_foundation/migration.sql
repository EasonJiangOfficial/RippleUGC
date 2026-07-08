-- ULTRA managed tier — Increment 2: additive foundation
-- (.claude/plan/ultra-workflow-v2.md §2.4, ultra-build-log.md Inc 2).
--
-- ADDITIVE ONLY: new tables + new nullable / defaulted columns. No DROP,
-- no RENAME, no NOT-NULL-without-default on an existing table
-- (ScheduledPost.isLate is NOT NULL but ships DEFAULT false; the updatedAt
-- NOT NULL columns are on brand-new tables). Safe to `migrate deploy` on prod.
--
-- New tables (VaProfile, VaWarmupTask) ship RLS-locked (deny-all to
-- anon/authenticated; the service-role Prisma client bypasses RLS) — matches
-- 20260702200000_ultra_phase0 + the v4 RLS pattern. See docs/SECURITY.md.

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "postIntervalMin" INTEGER DEFAULT 120;

-- AlterTable
ALTER TABLE "ScheduledPost" ADD COLUMN     "isLate" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "vaDecidedAt" TIMESTAMP(3),
ADD COLUMN     "vaSentToBrandAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "VaAssignment" ADD COLUMN     "vpnRegion" TEXT;

-- CreateTable
CREATE TABLE "VaProfile" (
    "id" TEXT NOT NULL,
    "vaUserId" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'America/Los_Angeles',
    "workingHours" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VaProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VaWarmupTask" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "vaUserId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "claimedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VaWarmupTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VaProfile_vaUserId_key" ON "VaProfile"("vaUserId");

-- CreateIndex
CREATE INDEX "VaWarmupTask_vaUserId_windowStart_idx" ON "VaWarmupTask"("vaUserId", "windowStart");

-- CreateIndex
CREATE INDEX "VaWarmupTask_status_windowEnd_idx" ON "VaWarmupTask"("status", "windowEnd");

-- CreateIndex
CREATE UNIQUE INDEX "VaWarmupTask_scheduledPostId_kind_key" ON "VaWarmupTask"("scheduledPostId", "kind");

-- AddForeignKey
ALTER TABLE "VaProfile" ADD CONSTRAINT "VaProfile_vaUserId_fkey" FOREIGN KEY ("vaUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VaWarmupTask" ADD CONSTRAINT "VaWarmupTask_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey (Codex MEDIUM: FK the assigned VA so a deleted VA can't orphan tasks)
ALTER TABLE "VaWarmupTask" ADD CONSTRAINT "VaWarmupTask_vaUserId_fkey" FOREIGN KEY ("vaUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS lockdown for the new public tables (deny-all to anon/authenticated; the
-- service-role Prisma client bypasses RLS). No per-table policies — matches
-- every other table (20260702200000_ultra_phase0 + the v4 sweep).
ALTER TABLE "VaProfile" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."VaProfile" FROM anon, authenticated;
ALTER TABLE "VaWarmupTask" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."VaWarmupTask" FROM anon, authenticated;
