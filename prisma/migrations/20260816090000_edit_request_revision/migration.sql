-- Ripple V2 — UNLIMITED FREE REVISIONS on a delivered edit request.
--
-- Owner, 2026-08-14: "revisions dont cost money for editors so yes unlimited
-- free revisions". The creator rejects a delivered cut with feedback, the
-- request goes back to CLAIMED with the SAME editor, they re-deliver, repeat
-- without limit.
--
-- ⚠️ PURELY ADDITIVE. One CREATE TABLE and its indexes. No column is dropped,
-- no type is changed, no existing row is touched, and there is NO BACKFILL:
-- every EditRequest that exists today simply has zero revisions, which is the
-- correct answer for all of them. `EditRequest.revisions` in schema.prisma is a
-- RELATION field, which emits no SQL on that table, so nothing about
-- "EditRequest" is altered here.
--
-- ⚠️ MONEY-FREE BY CONSTRUCTION. No pay, price or credit column. A revision
-- cannot recharge the creator (the 4-credit debit is keyed by
-- `editRequestChargeKey(editRequestId)` and spent at create time) and cannot
-- pay the editor twice ("EditorEarning"."editRequestId" is UNIQUE with
-- ON DELETE RESTRICT). Both constraints already existed; this table adds no
-- third opinion.
--
-- ⚠️ IDEMPOTENT throughout, same convention as the rest of this tree: every
-- CREATE is guarded so a re-apply to a scratch/dev database that already has
-- these objects is a no-op, not a P3018. Replays cleanly from an empty
-- database.
--
-- Applied to the LOCAL clone (ripple_dev @ localhost:5434) only. Never
-- production.

-- ─── (1) THE REVISION LEDGER ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "EditRequestRevision" (
  "id"                  TEXT NOT NULL,
  "editRequestId"       TEXT NOT NULL,
  -- 1-based round number. See the UNIQUE index below: it is what makes two
  -- concurrent rejections resolve to one winner rather than two round 2s.
  "revisionNumber"      INTEGER NOT NULL,
  -- What the creator asked to be changed. NOT NULL: a remake with no
  -- instruction is an editor being told to guess.
  "note"                TEXT NOT NULL,
  -- No FK, matching "PostRevisionEvent"."requestedByUserId" — the record must
  -- survive the actor's account being deleted.
  "requestedByUserId"   TEXT NOT NULL,
  -- The delivered cut this revision REJECTED, snapshotted before the request
  -- was flipped back to CLAIMED and "deliveredAssetPath" cleared. Without it
  -- the flip would destroy the only pointer to the editor's previous work.
  "supersededAssetPath" TEXT,
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "EditRequestRevision_pkey" PRIMARY KEY ("id")
);

-- THE CONCURRENCY GUARD. Two rejections racing on one request both read
-- `count = n` and both attempt `n + 1`; exactly one commits and the other gets
-- a P2002 the caller reports honestly. Without this a double-click produces two
-- rows numbered 2 and the history reads as nonsense.
CREATE UNIQUE INDEX IF NOT EXISTS "EditRequestRevision_editRequestId_revisionNumber_key"
  ON "EditRequestRevision" ("editRequestId", "revisionNumber");

-- The detail view's history read: newest first, bounded.
CREATE INDEX IF NOT EXISTS "EditRequestRevision_editRequestId_createdAt_idx"
  ON "EditRequestRevision" ("editRequestId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequestRevision_editRequestId_fkey'
      AND conrelid = to_regclass('public."EditRequestRevision"')
  ) THEN
    -- CASCADE: dropping a request drops its revision history with it. The
    -- history is ABOUT the request and is meaningless without it — unlike
    -- EditorEarning, which is about MONEY and therefore RESTRICTs.
    ALTER TABLE "EditRequestRevision"
      ADD CONSTRAINT "EditRequestRevision_editRequestId_fkey"
      FOREIGN KEY ("editRequestId") REFERENCES "EditRequest"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

-- ═══ ROW LEVEL SECURITY FOR THE NEW TABLE (REQUIRED — docs/SECURITY.md) ════
-- The catalog-driven enablement in 20260717000000_baseline ran its scan at ITS
-- apply time, so a table created by a LATER migration is not covered and would
-- deploy with RLS DISABLED and be exposed through the Supabase anon PostgREST
-- API. RLS ON, no POLICY: the table is reachable only through the app's own
-- Prisma connection (owner / bypassrls role). Same pattern as
-- EditorOrgApplication in 20260815100000.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  t text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH t IN ARRAY ARRAY['EditRequestRevision'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', t);
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', t);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', t);
    END IF;
  END LOOP;
END $$;
