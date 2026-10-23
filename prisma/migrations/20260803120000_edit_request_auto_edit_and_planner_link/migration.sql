-- Composer Plan-path ingredients → editor handoff, plus the OPTIONAL automated
-- editing stage (owner, 2026-08-03: "if someone clicks the plan mode they should
-- be able to upload assets, images, videos, sound effects, etc, and that should
-- be sent to the editor for an optional auto editing stage, have a toggle for
-- people to enable it").
--
-- ⚠️ NOT APPLIED TO ANY DATABASE BY THIS UNIT. Written and reviewed only. The
-- repo-root `.env.local` points at the PRODUCTION database, so `prisma migrate
-- dev` / `db push` / `migrate reset` from a dev machine would mutate production;
-- this file was authored BY HAND against `prisma/schema.prisma` and never
-- executed. It opens no connection and nothing in this unit runs it.
--
-- ─── APPLY ORDER ───────────────────────────────────────────────────────────
-- `prisma migrate deploy` applies migrations in DIRECTORY-NAME (lexicographic)
-- order, NOT merge order. `20260803120000_...` sorts strictly AFTER
-- `20260802090000_lesson_video_transcoding` (the current last migration) and
-- after `20260730010000_editor_marketplace`, which CREATES the "EditRequest"
-- table this file alters. The only other pre-existing object REFERENCEd is
-- "ScheduledPost", created by the 2026-07-17 baseline. The chain therefore still
-- replays from an EMPTY database. Do not rename this directory to anything that
-- sorts earlier.
--
-- ─── NO `CONCURRENTLY` HERE, SO IT BELONGS IN `prisma/migrations/` ─────────
-- `prisma/manual/` exists for `CREATE INDEX CONCURRENTLY`, which Postgres
-- refuses inside a transaction block (25001) and which would therefore hard-fail
-- the production Vercel build that runs `prisma migrate deploy`. Every index
-- below is an ordinary build. Both new indexes are on columns that are NULL for
-- every existing row (a plain `ADD COLUMN ... NULL` writes no rows on PG 11+,
-- and `autoEdit BOOLEAN NOT NULL DEFAULT false` is likewise metadata-only on
-- PG 11+), so the build takes an ACCESS EXCLUSIVE lock for a catalog update and
-- an index build over a table whose relevant columns are entirely NULL. That is
-- the ordinary case this directory is for.
--
-- ─── WHY EVERY STATEMENT IS IDEMPOTENT ─────────────────────────────────────
-- Same reason as `20260730010000_editor_marketplace`: this lands on a long-lived
-- V2 branch that will be applied to scratch/dev databases repeatedly. Postgres
-- has no `ADD CONSTRAINT IF NOT EXISTS`, so constraints are guarded on
-- pg_constraint by hand; everything else uses a native `IF NOT EXISTS`.
--
-- ─── NO ENUM, AGAIN ────────────────────────────────────────────────────────
-- `autoEditStage` is free-form TEXT bounded by a CHECK, matching
-- `EditRequest.status` / `EditTask.status` / `VaWarmupTask.status` /
-- `ScheduledPost.editorState`. It also sidesteps `ALTER TYPE ... ADD VALUE`'s
-- transactional restriction (a value added inside a transaction cannot be USED
-- until it commits), which is what bit the LITE addition in
-- `20260730000000_hyper_credits`.
--
-- ─── NOT-SCHEMA-REPRESENTABLE OBJECTS CREATED HERE ─────────────────────────
-- The CHECK constraints in §3 are invisible to Prisma introspection/diff (so
-- they cause NO drift), which also means a future regeneration of
-- `20260717000000_baseline` MUST re-append them by hand — see
-- prisma/migrations/README.md §"Non-schema-representable objects".
--
-- ─── NO RLS BLOCK ──────────────────────────────────────────────────────────
-- Deliberately absent: this migration CREATES NO TABLE. "EditRequest" already
-- had `ENABLE ROW LEVEL SECURITY` and the anon/authenticated REVOKEs applied by
-- `20260730010000_editor_marketplace`, and both are table-level — a new COLUMN
-- inherits them. `prisma/__tests__/rls-new-table-guard.test.ts` scans for
-- CREATE TABLE, so it has nothing to find here.

-- ════════════════════════════════════════════════════════════════════════
-- 1) THE PLANNER LINK — `EditRequest.scheduledPostId`.
--
--    The Q12.6 link runs DELIVERED-REQUEST → NEW PLANNER ROW. This column is
--    the OPPOSITE direction: the New-video composer's Plan path already has a
--    ScheduledPost in hand (it is the post being planned) when the creator
--    attaches ingredients, so the request points AT it.
--
--    That is what stops the two directions colliding.
--    `addDeliveredEditToPlanner` previously had no column to key on and
--    composed `Video.storagePath`'s uniqueness with an advisory lock to stay
--    idempotent. It now ALSO reads this column and returns the linked row, so a
--    composer-raised request cannot end up with a second planner row for the
--    same video. Requests raised from /editing keep `NULL` here and keep the
--    original behaviour exactly.
--
--    SET NULL on delete: deleting a planner row must never destroy a paid-for
--    editing request, and must never cascade into an "EditorEarning" whose FK
--    deliberately RESTRICTs.
-- ════════════════════════════════════════════════════════════════════════
ALTER TABLE "EditRequest" ADD COLUMN IF NOT EXISTS "scheduledPostId" TEXT;

-- ════════════════════════════════════════════════════════════════════════
-- 2) THE OPTIONAL AUTOMATED EDITING STAGE.
--
--    `autoEdit`      — the creator's CONSENT, recorded at submit. DEFAULT false.
--    `autoEditStage` — where that automated pass has got to. NULL when consent
--                      was not given.
--
--    ⚠️ `autoEdit` DEFAULTS TO false AND THAT IS THE PRODUCT DECISION. The owner
--    said "optional… have a toggle for people to enable it" — enable, not
--    disable. Every EXISTING row therefore backfills to false/NULL, which is
--    exactly right: nobody who submitted a request before this feature existed
--    consented to an automated pass over their footage.
--
--    `autoEditStage` is ORTHOGONAL to `status` and is NOT a fifth status value.
--    Adding one would have hidden the request from all four `status`-keyed
--    indexes and from both Q14 timeout sweeps — and with NO automated editing
--    engine in this repo, a request parked there would sit forever with the
--    creator's 4 credits spent and no refund path. See lib/editor/auto-edit.ts.
-- ════════════════════════════════════════════════════════════════════════
ALTER TABLE "EditRequest" ADD COLUMN IF NOT EXISTS "autoEdit" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "EditRequest" ADD COLUMN IF NOT EXISTS "autoEditStage" TEXT;

-- Reuse lookup + "does this planner row already have a request?".
CREATE INDEX IF NOT EXISTS "EditRequest_scheduledPostId_idx" ON "EditRequest"("scheduledPostId");
-- A future auto-edit worker's PENDING queue read, oldest first.
CREATE INDEX IF NOT EXISTS "EditRequest_autoEditStage_createdAt_idx" ON "EditRequest"("autoEditStage", "createdAt");

-- ════════════════════════════════════════════════════════════════════════
-- 3) Foreign key + CHECK constraints. Postgres has no
--    `ADD CONSTRAINT IF NOT EXISTS`, so each is guarded on pg_constraint,
--    matched on (conname, conrelid) because constraint names are unique per
--    TABLE not per schema. `to_regclass` (not `::regclass`) so a missing table
--    yields NULL instead of raising.
-- ════════════════════════════════════════════════════════════════════════
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_scheduledPostId_fkey'
      AND conrelid = to_regclass('public."EditRequest"')
  ) THEN
    ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_scheduledPostId_fkey"
      FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- (a) The automated stage is a CLOSED set, exactly as `status` is. A typo'd
  --     stage would make a request invisible to a future auto-edit worker's
  --     queue read while still LOOKING enabled to the creator.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_autoEditStage_known'
      AND conrelid = to_regclass('public."EditRequest"')
  ) THEN
    ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_autoEditStage_known"
      CHECK (
        "autoEditStage" IS NULL
        OR "autoEditStage" IN ('PENDING', 'RUNNING', 'COMPLETE', 'FAILED', 'SKIPPED')
      );
  END IF;

  -- (b) ⛔ CONSENT AND STATE CANNOT DISAGREE:
  --        autoEdit = false  ⇔  autoEditStage IS NULL.
  --
  --     This is the constraint that makes "OFF by default" structural rather
  --     than conventional. Without it a code path could set a stage on a
  --     request whose creator never enabled the toggle — i.e. queue an
  --     automated edit over someone's footage without their consent — and
  --     nothing in the database would object. The mirror image (autoEdit true
  --     with a NULL stage) is a request that claims to want an automated pass
  --     but is in no queue: enabled, and silently inert.
  --
  --     `lib/editor/auto-edit.ts#isAutoEditPairCoherent` is the same rule in
  --     code. Both exist because they fail at different times: that one turns a
  --     bad write into a test failure, this one turns it into a rejected
  --     transaction even from a path that never imported the module.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_autoEdit_stage_coherent'
      AND conrelid = to_regclass('public."EditRequest"')
  ) THEN
    ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_autoEdit_stage_coherent"
      CHECK (
        ("autoEdit" = false AND "autoEditStage" IS NULL)
        OR ("autoEdit" = true AND "autoEditStage" IS NOT NULL)
      );
  END IF;
END $$;
