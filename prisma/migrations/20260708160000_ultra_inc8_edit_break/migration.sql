-- ULTRA managed tier — Increment 8: durable editor Pause/Resume + per-post net
-- editing time (docs/plan Ultra Inc 8).
--
-- ADDITIVE ONLY: one brand-new table (EditBreak) + its indexes/FKs, plus two
-- new DEFAULTED columns on ScheduledPost (editNetMs / editBreakCount). No DROP,
-- no RENAME, no NOT-NULL-without-default on an existing column — the new
-- columns are `INTEGER NOT NULL DEFAULT 0`, so every pre-existing ScheduledPost
-- row backfills to 0 safely. This does NOT add an `editorState` value and does
-- NOT touch the footage state machine — a "break" is a NEW additive table, a
-- paused post STAYS in the EDITING creative phase. Safe to `migrate deploy` on
-- prod.
--
-- The new table ships RLS-locked (deny-all to anon/authenticated; the
-- service-role Prisma client bypasses RLS) — matches 20260708130000_ultra_inc6b
-- + the v4 RLS pattern (20260707130000_enable_rls_all_public_tables_v4). See
-- docs/SECURITY.md. MONEY-FREE: pure workflow timestamps, never any pay field.

-- AlterTable
ALTER TABLE "ScheduledPost" ADD COLUMN     "editBreakCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "editNetMs" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "EditBreak" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "editorUserId" TEXT NOT NULL,
    "editRevisionCount" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EditBreak_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EditBreak_scheduledPostId_idx" ON "EditBreak"("scheduledPostId");

-- CreateIndex
CREATE INDEX "EditBreak_scheduledPostId_endedAt_idx" ON "EditBreak"("scheduledPostId", "endedAt");

-- CreateIndex
CREATE INDEX "EditBreak_editorUserId_idx" ON "EditBreak"("editorUserId");

-- ─── At most ONE open break per post ────────────────────────────────────────
-- A partial unique index (only rows with endedAt IS NULL) makes a second
-- concurrent Pause on the same post fail at the DB, so a post can never be
-- "double-opened". Not expressible in the Prisma schema (raw SQL only) — the
-- Prisma client is unaware of it, which is fine: it is a pure DB-side guard.
CREATE UNIQUE INDEX "EditBreak_one_open_per_post"
    ON "EditBreak"("scheduledPostId")
    WHERE "endedAt" IS NULL;

-- AddForeignKey
ALTER TABLE "EditBreak" ADD CONSTRAINT "EditBreak_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditBreak" ADD CONSTRAINT "EditBreak_editorUserId_fkey" FOREIGN KEY ("editorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── RLS v4: lock the new table (deny-all to anon/authenticated) ─────────────
ALTER TABLE "public"."EditBreak" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."EditBreak" FROM anon, authenticated;
