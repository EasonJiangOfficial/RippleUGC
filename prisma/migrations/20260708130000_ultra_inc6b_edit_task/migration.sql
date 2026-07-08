-- ULTRA managed tier — Increment 6b: the shared editor POOL (EditTask)
-- (.claude/plan/ultra-workflow-v2.md §1 / §5.x, ultra-build-log.md Inc 6b).
--
-- ADDITIVE ONLY: one brand-new table + its indexes + FKs. No DROP, no RENAME,
-- no NOT-NULL-without-default on an existing table. The per-creator
-- EditorAssignment flow (non-Ultra) is UNTOUCHED — the pool is an additive
-- Ultra layer. Safe to `migrate deploy` on prod.
--
-- The new table ships RLS-locked (deny-all to anon/authenticated; the
-- service-role Prisma client bypasses RLS) — matches 20260708120000_ultra_inc2
-- + the v4 RLS pattern (20260707130000_enable_rls_all_public_tables_v4). See
-- docs/SECURITY.md.

-- CreateTable
CREATE TABLE "EditTask" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "campaignId" TEXT,
    "brandId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "editorUserId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "revisionNote" TEXT,
    "editRevisionCount" INTEGER NOT NULL DEFAULT 0,
    "lastNudgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EditTask_scheduledPostId_key" ON "EditTask"("scheduledPostId");

-- CreateIndex
CREATE INDEX "EditTask_brandId_status_idx" ON "EditTask"("brandId", "status");

-- CreateIndex
CREATE INDEX "EditTask_editorUserId_status_idx" ON "EditTask"("editorUserId", "status");

-- CreateIndex
CREATE INDEX "EditTask_status_idx" ON "EditTask"("status");

-- CreateIndex
CREATE INDEX "EditTask_status_claimedAt_idx" ON "EditTask"("status", "claimedAt");

-- AddForeignKey
ALTER TABLE "EditTask" ADD CONSTRAINT "EditTask_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditTask" ADD CONSTRAINT "EditTask_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditTask" ADD CONSTRAINT "EditTask_editorUserId_fkey" FOREIGN KEY ("editorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditTask" ADD CONSTRAINT "EditTask_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── RLS v4: lock the new table (deny-all to anon/authenticated) ─────────────
ALTER TABLE "public"."EditTask" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."EditTask" FROM anon, authenticated;
