-- Durable revision-iteration ledger (owner directive 2026-07-10: "iterations
-- per brand should be tracked"). ADDITIVE ONLY — one brand-new table, no DROP,
-- no RENAME, no NOT-NULL-without-default on an existing column. Safe to
-- `migrate deploy` on prod.
--
-- NO BACKFILL: the pre-existing ScheduledPost.editRevisionCount counter
-- CONFLATES VA/brand-driven revisions with creator self-revisions (both share
-- lib/footage/workflow.ts's REQUEST_REVISION transition) and cannot be
-- disambiguated after the fact — this table's history starts at deploy.
--
-- Ships RLS-locked (deny-all to anon/authenticated; the service-role Prisma
-- client bypasses RLS) — matches 20260708130000_ultra_inc6b_edit_task +
-- 20260708160000_ultra_inc8_edit_break + the v4 RLS pattern
-- (20260707130000_enable_rls_all_public_tables_v4). MONEY-FREE.

-- CreateTable
CREATE TABLE "PostRevisionEvent" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "note" TEXT,
    "requestedByUserId" TEXT,
    "brandId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostRevisionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex — admin "by brand" rollup: brandId + createdAt range/order.
CREATE INDEX "PostRevisionEvent_brandId_createdAt_idx" ON "PostRevisionEvent"("brandId", "createdAt");

-- CreateIndex — per-post history + "latest note for this post" lookup.
CREATE INDEX "PostRevisionEvent_scheduledPostId_createdAt_idx" ON "PostRevisionEvent"("scheduledPostId", "createdAt");

-- AddForeignKey
ALTER TABLE "PostRevisionEvent" ADD CONSTRAINT "PostRevisionEvent_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── RLS v4: lock the new table (deny-all to anon/authenticated) ─────────────
ALTER TABLE "public"."PostRevisionEvent" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."PostRevisionEvent" FROM anon, authenticated;
