-- HUMAN-in-the-loop DAILY warmup queue (VA product, #172).
--
-- One WarmupTask per (connected account, UTC day index). The queue is worked by
-- a human VA in /va/warmup — DISTINCT from the automated engagement bot
-- (EngagementSession). `day` = floor(epochMs / 86_400_000); the
-- UNIQUE(connectedAccountId, day) is what makes the daily generation idempotent
-- (createMany skipDuplicates never double-creates a day's task).

-- CreateEnum
CREATE TYPE "WarmupTaskStatus" AS ENUM ('PENDING', 'CLAIMED', 'DONE', 'QA_PASSED', 'QA_FAILED');

-- CreateTable
CREATE TABLE "WarmupTask" (
    "id" TEXT NOT NULL,
    "vaUserId" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "connectedAccountId" TEXT NOT NULL,
    "day" INTEGER NOT NULL,
    "status" "WarmupTaskStatus" NOT NULL DEFAULT 'PENDING',
    "claimedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WarmupTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WarmupTask_connectedAccountId_day_key"
  ON "WarmupTask"("connectedAccountId", "day");
CREATE INDEX "WarmupTask_vaUserId_day_idx" ON "WarmupTask"("vaUserId", "day");
CREATE INDEX "WarmupTask_creatorUserId_idx" ON "WarmupTask"("creatorUserId");

-- AddForeignKey
ALTER TABLE "WarmupTask" ADD CONSTRAINT "WarmupTask_vaUserId_fkey"
  FOREIGN KEY ("vaUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WarmupTask" ADD CONSTRAINT "WarmupTask_creatorUserId_fkey"
  FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WarmupTask" ADD CONSTRAINT "WarmupTask_connectedAccountId_fkey"
  FOREIGN KEY ("connectedAccountId") REFERENCES "ConnectedAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS lockdown: new public tables ship locked (only the BYPASSRLS service /
-- Prisma superuser connection reads them) — matches the 2026-06-30 RLS
-- re-enable sweep (#504) and the editor_role / ultra_phase0 pattern. RLS-on +
-- zero policies = deny-all for anon + authenticated; the REVOKE is
-- defence-in-depth so the Supabase REST API cannot reach the table.
ALTER TABLE "WarmupTask" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "WarmupTask" FROM anon, authenticated;
