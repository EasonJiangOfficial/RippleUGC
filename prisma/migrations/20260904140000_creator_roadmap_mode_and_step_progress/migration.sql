-- ═══════════════════════════════════════════════════════════════════════════
-- THE SEQUENCED, VIDEO-GATED CREATOR ROADMAP.
--
-- Owner, 2026-09-04, verbatim: *"for v2 everyone should get the onboarding
-- roadmap page, people who are already onboarded too, but those people should
-- be able to check things off themselves instead of the system checking for
-- them. ... make sure videos are attachable ... You can't move on to the next
-- step until you've completed the steps in order. Which also means watching the
-- videos. Make it mandatory for them to watch it."*
--
-- Two additions, no data loss, nothing dropped:
--   1. "User"."roadmapMode"                — SYSTEM (default) or MANUAL.
--   2. "CreatorOnboardingStepProgress"     — per (creator, step): the video was
--                                            watched to the end, and/or the
--                                            creator ticked the step by hand.
--
-- ═══ THE BACKFILL, AND WHY THE BOUND IS THE COLUMN AND NOT A TIMESTAMP ═════
-- Every User row that exists when this runs predates the feature, so all of
-- them are MANUAL. The statement must describe a CLOSED SET: re-running it (a
-- replay, a `migrate resolve`, a restore) must match exactly the same rows and
-- can never catch an account created after the cutover and demote it to MANUAL.
--
-- ⚠️ THIS WAS A HAND-WRITTEN INSTANT — a createdAt bound naming 14:00 on the
-- day this was written — AND THAT BROKE THE PREMISE ABOVE. It was typed on the
-- day the migration was WRITTEN; the migration reaches production on the day it
-- is DEPLOYED, and production is dozens of migrations behind
-- (docs/V2-DEPLOY-RUNBOOK.md). Every account created in the window between the
-- two is an existing, already-onboarded, paying creator that the backfill walks
-- straight past, leaving them in SYSTEM mode — nav-locked and bounced to
-- /roadmap on every navigation until they re-do steps they finished months ago.
-- The window opened the moment the literal was typed and widened by a day for
-- every day launch slipped.
--
-- ⛳ THE BOUND IS NOW "DID THIS COLUMN EXIST BEFORE THIS STATEMENT RAN", WHICH
-- IS THE INSTANT THE MIGRATION FIRST RAN, RECORDED RATHER THAN GUESSED. Both
-- properties the header asked for, and no third one to keep in sync:
--   · FIRST RUN — the column did not exist a moment ago, so every row in the
--     table predates the feature by construction, whatever the clock says.
--   · EVERY REPLAY — the column exists, so the UPDATE does not run at all and
--     cannot demote a post-cutover account. `roadmapMode` is left exactly as
--     the product set it.
-- An empty-database replay is the same: no rows, nothing to update.
--
-- ⚠️ MANUAL IS THE LOOSER STATE, WHICH IS WHY IT IS SAFE TO GET WRONG IN THIS
-- DIRECTION AND ONLY THIS ONE. A MANUAL creator is never nav-locked and never
-- bounced into onboarding — the checklist becomes a video course they tick
-- themselves. Backfilling SYSTEM instead would have walled every existing
-- paying creator behind steps they finished months ago and videos that do not
-- exist yet. There is no "wrong but harmless" in that direction.
--
-- ═══ IDEMPOTENT BY CONSTRUCTION ════════════════════════════════════════════
-- The enum create is wrapped in a duplicate_object guard, the column and table
-- are IF NOT EXISTS, and the backfill is bounded as described above — so an
-- EMPTY-DATABASE REPLAY in either order succeeds. See
-- prisma/__tests__/migration-apply-order.adversarial.test.ts.
-- ═══════════════════════════════════════════════════════════════════════════

-- CreateEnum
DO $$
BEGIN
  CREATE TYPE "RoadmapMode" AS ENUM ('SYSTEM', 'MANUAL');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

-- AlterTable + Backfill, in ONE block because the backfill's bound IS "was the
-- column there a statement ago". Splitting them would lose the only evidence of
-- which run this is. See the header.
DO $$
DECLARE
  column_existed boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'User'
       AND column_name = 'roadmapMode'
  ) INTO column_existed;

  ALTER TABLE "User"
    ADD COLUMN IF NOT EXISTS "roadmapMode" "RoadmapMode" NOT NULL DEFAULT 'SYSTEM';

  IF NOT column_existed THEN
    -- FIRST RUN ONLY: every account that already existed is MANUAL.
    -- The `roadmapMode` = 'SYSTEM' predicate is belt-and-braces — on a first
    -- run the column default has just made it true for every row — and it is
    -- kept so the statement still reads as the narrowing it is.
    UPDATE "User"
       SET "roadmapMode" = 'MANUAL'
     WHERE "roadmapMode" = 'SYSTEM';
  END IF;
END
$$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "CreatorOnboardingStepProgress" (
  "id"                TEXT NOT NULL,
  "userId"            TEXT NOT NULL,
  -- A `CreatorOnboardingStepId` literal ("discord", "campaign", …). TEXT and
  -- not an enum on purpose: the step list is code and has already lost three
  -- ids to tombstones, so a stranded row must be inert, never a type migration.
  "stepId"            TEXT NOT NULL,
  -- Reached the end of the step's attached video. Write-once.
  "videoWatchedAt"    TIMESTAMP(3),
  -- Ticked by hand. MANUAL creators only — the route refuses SYSTEM outright.
  "manualCompletedAt" TIMESTAMP(3),
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         TIMESTAMP(3) NOT NULL,

  CONSTRAINT "CreatorOnboardingStepProgress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CreatorOnboardingStepProgress_userId_stepId_key"
  ON "CreatorOnboardingStepProgress"("userId", "stepId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CreatorOnboardingStepProgress_userId_idx"
  ON "CreatorOnboardingStepProgress"("userId");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "CreatorOnboardingStepProgress"
    ADD CONSTRAINT "CreatorOnboardingStepProgress_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

-- ═══ RLS ═══════════════════════════════════════════════════════════════════
-- Post-baseline tables must enable RLS in the same migration that creates them
-- (docs/SECURITY.md; guarded by prisma/__tests__/rls-new-table-guard.test.ts).
--
-- These rows name ONE creator's own onboarding progress — which step videos
-- they watched, which steps they ticked. The only readers are the roadmap
-- loader and the four creator step routes, all of which fence on the acting
-- session's userId. Nothing reaches this table through PostgREST, so anon and
-- authenticated are revoked outright rather than given a policy.
--
-- Idempotent: ENABLE ROW LEVEL SECURITY on an RLS-enabled table is a no-op, and
-- a REVOKE of a privilege that is not held is a no-op.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'CreatorOnboardingStepProgress');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'CreatorOnboardingStepProgress');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'CreatorOnboardingStepProgress');
  END IF;
END $$;
