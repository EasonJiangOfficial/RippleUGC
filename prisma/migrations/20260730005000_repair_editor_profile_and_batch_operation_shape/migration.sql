-- ═══════════════════════════════════════════════════════════════════════════
-- REPAIR: reconcile the SHAPE of two tables production already has, BEFORE the
-- pending V2 migrations that assume the V2 shape.
--
-- ═══ WHY THIS FILE EXISTS ═════════════════════════════════════════════════
-- `main` and this branch each authored "EditorProfile" and "BatchOperation"
-- independently, and production applied MAIN's authoring:
--
--   EditorProfile   <- 20260820180000_editor_workflow_and_identity  (main)
--   BatchOperation  <- 20260822120000_batch_operation               (main)
--
-- The V2 files that create the same tables sort EARLIER, and every one of them
-- uses `CREATE TABLE IF NOT EXISTS`. That guard tests an object's NAME and never
-- its SHAPE, so against production those CREATEs silently no-op — and then later
-- statements in the SAME file reference columns that were never created:
--
--   20260730010000_editor_marketplace:74
--     CREATE INDEX ... ON "EditorProfile"("globalScope", "active")
--       -> 42703  column "globalScope" does not exist
--
-- A failed migration writes a failed `_prisma_migrations` row, and P3009 then
-- blocks EVERY later `migrate deploy` — on Vercel and on all three Railway
-- workers — until a human runs `prisma migrate resolve` against production.
-- Reproduced against a real Postgres by
-- `integration/migration-chain-replay.integration.test.ts`, which builds a
-- database from `origin/main`'s migration set and replays the pending set on it.
--
-- ═══ WHY A NEW MIGRATION AND NOT AN EDIT ══════════════════════════════════
-- The obvious repair is to add these columns inside 20260730010000, ahead of its
-- index. That file is UNAPPLIED on production, so the edit would work there — but
-- it IS applied in developers' local databases, and while `migrate deploy` skips
-- checksum validation, `migrate dev` does NOT. Editing it would break every local
-- flow with a P3006 checksum mismatch. A new, earlier-sorting migration reaches
-- production the same way and costs nobody a `migrate resolve`.
--
-- ═══ WHY EVERY ALTER IS GUARDED ON TABLE EXISTENCE ════════════════════════
-- This file sorts BEFORE the migrations that CREATE these tables, so on a FRESH
-- database neither table exists yet when it runs. `ALTER TABLE ... ADD COLUMN IF
-- NOT EXISTS` still errors 42P01 on a missing TABLE — the IF NOT EXISTS guards
-- only the COLUMN. The `information_schema` guards below make this file a
-- complete no-op from empty and a repair against production, and BOTH cases are
-- asserted by the replay test.
--
-- Strictly additive. Every column is nullable or carries a default, so no
-- existing row is rejected and nothing that reads today stops reading.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── EditorProfile: the four columns V2 adds and production does not have ────
--
-- These are the marketplace SCOPE dimension (see 20260730010000's own header):
-- a GLOBAL editor holds one seat in the Ripple platform org and this table
-- carries their REACH. Defaults match that file exactly — `globalScope` false
-- (org-confined, the conservative direction: a pre-existing editor does NOT
-- silently gain platform-wide reach) and `active` true (an editor production
-- already approved stays workable).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'EditorProfile'
  ) THEN
    ALTER TABLE "EditorProfile"
      ADD COLUMN IF NOT EXISTS "globalScope" BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS "grantedByUserId" TEXT,
      ADD COLUMN IF NOT EXISTS "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
  END IF;
END
$$;

-- ── BatchOperation."editRequestId" — THE ONE THAT DOES NOT FAIL AT DEPLOY ───
--
-- prisma/schema.prisma declares `editRequestId` on `BatchOperation`, so the
-- generated client names it in the RETURNING list of every `create()` — even
-- when the payload omits it. Production's BatchOperation came from main's
-- 20260822120000 and has seven columns, not this one. The V2 file that would add
-- it (20260814120000:154) is inside a `CREATE TABLE IF NOT EXISTS` that no-ops,
-- and the reconciliation `ALTER` in 20260822120000 lists six columns and omits
-- this one.
--
-- So the deploy goes GREEN and `recordBatchOperation`
-- (lib/idempotency/batch-operation-record.ts) then raises P2022 on EVERY batch
-- write. `findBatchOperation` catches and degrades; the recorder does not. That
-- is why this belongs in the repair and not in a runtime fix: the column is
-- declared, so the only correct answer is for it to exist.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'BatchOperation'
  ) THEN
    ALTER TABLE "BatchOperation"
      ADD COLUMN IF NOT EXISTS "editRequestId" TEXT;
  END IF;
END
$$;
