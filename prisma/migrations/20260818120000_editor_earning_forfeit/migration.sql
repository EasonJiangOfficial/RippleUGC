-- Ripple V2 — EDITOR PAY MOVES TO THE CLAIM, AND A LOST JOB FORFEITS THE PAY.
--
-- Owner, 2026-08-15: *"for editor switch to paid on request not on delivery"*,
-- and the first editor LOSES that payment in every non-delivery case
-- (late-repool, late-refund, voluntary release).
--
-- ⚠️ THE PROBLEM THIS MIGRATION EXISTS TO SOLVE, STATED PLAINLY.
-- Pay used to be minted at DELIVERY, so one request could only ever have one
-- accrual and `EditorEarning_editRequestId_key` (a plain UNIQUE) was the
-- idempotency guard. Minting at CLAIM breaks that assumption: a job can be
-- claimed by editor A, forfeited, and re-claimed by editor B. Under the old
-- UNIQUE, A's dead row would BLOCK B's live one and B would work for nothing —
-- which is precisely the ledger corruption the release path used to refuse
-- outright to avoid.
--
-- So the uniqueness is NARROWED, not removed:
--
--     at most one LIVE accrual per request   (partial UNIQUE, below)
--
-- rather than "at most one accrual per request". Every forfeited row survives
-- alongside the live one as history.
--
-- ⚠️ PURELY ADDITIVE TO THE DATA. Three nullable columns, one CHECK widened,
-- two CHECKs added, one index swapped for two. NO ROW IS DELETED, NO COLUMN IS
-- DROPPED, and no existing value changes: every row in production today has
-- `forfeitedAt IS NULL`, so each one is its request's live accrual and the new
-- partial unique admits all of them unchanged. The FK stays ON DELETE RESTRICT —
-- an owed accrual must still fail loudly rather than be erased.
--
-- ⚠️ THE INDEX SWAP IS THE ONLY NON-TRIVIAL STEP. Dropping
-- `EditorEarning_editRequestId_key` widens what the database will accept, so the
-- replacement partial unique is created FIRST and the old one dropped after —
-- there is no instant at which two live accruals could be inserted.
--
-- ⚠️ MONEY DIRECTION. This migration can only ever make an accrual UNPAYABLE
-- (FORFEITED leaves the `status = 'RECORDED'` pool that
-- lib/editor/withdrawal.ts sums and that lib/editor/payout.ts requires). It
-- cannot pay anyone, and it creates no payout capability.
--
-- ⚠️ IDEMPOTENT throughout, same convention as the rest of this tree: every
-- statement is guarded so a re-apply to a scratch/dev database is a no-op, not
-- a P3018. Replays cleanly from an empty database.
--
-- Applied to the LOCAL clone (ripple_dev @ localhost:5434) only. Never production.

-- ─── (1) THE FORFEIT TRAIL ──────────────────────────────────────────────────
-- Nullable, no default, no backfill: a NULL here means "never forfeited", which
-- is the true and correct answer for every row that exists today.
ALTER TABLE "EditorEarning"
  ADD COLUMN IF NOT EXISTS "forfeitedAt"       TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "forfeitReason"     TEXT,
  ADD COLUMN IF NOT EXISTS "forfeitedByUserId" TEXT;

-- ─── (2) AT MOST ONE **LIVE** ACCRUAL PER REQUEST ───────────────────────────
-- CREATED BEFORE THE OLD UNIQUE IS DROPPED (see the header). The predicate is
-- `forfeitedAt IS NULL` rather than `status <> 'FORFEITED'` because a partial
-- index on a NULL test is the cheaper, more selective form, and (3c) below binds
-- the two expressions together so they can never disagree.
--
-- Same shape and same table as "EditorEarning_payoutProviderId_key", which has
-- been a SQL-only partial unique here since
-- 20260731130000_publish_handoff_and_editor_payout. Prisma cannot express a
-- partial index, so schema.prisma carries no `@unique` on this field — see its
-- doc comment, and the guard test that stops one being added back.
CREATE UNIQUE INDEX IF NOT EXISTS "EditorEarning_editRequestId_live_key"
  ON "EditorEarning" ("editRequestId")
  WHERE "forfeitedAt" IS NULL;

-- The lookup half of the old unique. `findFirst({ where: { editRequestId } })`
-- and "every accrual on this job" must stay an index seek.
CREATE INDEX IF NOT EXISTS "EditorEarning_editRequestId_idx"
  ON "EditorEarning" ("editRequestId");

-- Only now is the old, too-strict constraint removed.
DROP INDEX IF EXISTS "EditorEarning_editRequestId_key";

-- ─── (3) THE STATUS SET, WIDENED BY EXACTLY ONE VALUE ───────────────────────
DO $$
BEGIN
  -- (3a) Drop the previous bound. Named defensively for BOTH historical names:
  -- the original 20260730010000 constraint was "..._status_recorded_only" and
  -- 20260731130000 replaced it with "..._status_allowed". A database that
  -- somehow still carries the older name must not end up with two CHECKs, one
  -- of which forbids FORFEITED.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEarning_status_recorded_only'
      AND conrelid = to_regclass('public."EditorEarning"')
  ) THEN
    ALTER TABLE "EditorEarning" DROP CONSTRAINT "EditorEarning_status_recorded_only";
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEarning_status_allowed'
      AND conrelid = to_regclass('public."EditorEarning"')
  ) THEN
    ALTER TABLE "EditorEarning" DROP CONSTRAINT "EditorEarning_status_allowed";
  END IF;

  -- (3b) The new bound. FORFEITED joins the set; nothing leaves it.
  ALTER TABLE "EditorEarning" ADD CONSTRAINT "EditorEarning_status_allowed"
    CHECK ("status" IN ('RECORDED', 'PAID', 'FAILED', 'FORFEITED'));

  -- (3c) STATUS AND STAMP CANNOT DISAGREE. Two columns describing one fact is
  -- exactly the shape that drifts, and here the drift is expensive in both
  -- directions: a row that is FORFEITED but not stamped is money taken with no
  -- reason recorded, and a row that is stamped but still RECORDED is money the
  -- editor can still withdraw. The equivalence is enforced, not documented.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEarning_forfeit_coherent'
      AND conrelid = to_regclass('public."EditorEarning"')
  ) THEN
    ALTER TABLE "EditorEarning" ADD CONSTRAINT "EditorEarning_forfeit_coherent"
      CHECK (
        ("status" = 'FORFEITED') = ("forfeitedAt" IS NOT NULL)
        AND ("status" = 'FORFEITED') = ("forfeitReason" IS NOT NULL)
      );
  END IF;

  -- (3d) THE REASON IS A CLOSED SET. "Why did this editor lose $3.50" has to be
  -- aggregatable — the same argument as "EditRequestIssue"."reasonCode" and the
  -- same mechanism (a CHECK, not a Postgres ENUM, so a fifth reason later is an
  -- ALTER of a constraint rather than a type migration that locks the table).
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEarning_forfeitReason_allowed'
      AND conrelid = to_regclass('public."EditorEarning"')
  ) THEN
    ALTER TABLE "EditorEarning" ADD CONSTRAINT "EditorEarning_forfeitReason_allowed"
      CHECK (
        "forfeitReason" IS NULL
        OR "forfeitReason" IN (
          'LATE_REPOOL', 'LATE_REFUND', 'VOLUNTARY_RELEASE', 'LATE_AUTO_REFUND'
        )
      );
  END IF;

  -- (3e) ⛔ MONEY THAT HAS ALREADY LEFT CANNOT BE FORFEITED. If a payout rail
  -- has stamped a row PAID with a provider reference, the cash is gone and no
  -- application bug, admin script or future lane may pretend otherwise. The
  -- application refuses this too (the forfeit CAS is guarded on
  -- `status = 'RECORDED'`), and this is the independent database-level backstop
  -- for the same rule — the one that holds against raw SQL.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEarning_forfeit_never_paid'
      AND conrelid = to_regclass('public."EditorEarning"')
  ) THEN
    ALTER TABLE "EditorEarning" ADD CONSTRAINT "EditorEarning_forfeit_never_paid"
      CHECK (NOT ("status" = 'FORFEITED' AND "payoutProviderId" IS NOT NULL));
  END IF;
END
$$;

-- ─── (4) THE FORFEIT SWEEP'S READ PATH ──────────────────────────────────────
-- "Which of this editor's accruals are still live" is asked by the withdrawal
-- balance, the dashboard summary and the release-rate denominator. The existing
-- ("editorUserId", "status") index already serves it; nothing new is needed and
-- nothing is added here. Stated so the absence reads as a decision.

-- ─── (5) RLS ────────────────────────────────────────────────────────────────
-- "EditorEarning" already has ROW LEVEL SECURITY enabled (20260730010000, §RLS)
-- and this migration creates NO NEW TABLE, so there is nothing to enable. Adding
-- columns to a table that is already RLS-protected does not change its exposure.
-- Stated explicitly because docs/SECURITY.md requires every migration to answer
-- the question, and "no new table" is the answer.
