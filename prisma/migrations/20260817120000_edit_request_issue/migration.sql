-- Ripple V2 — THE EDITOR CANCELLATION LOOP.
--
-- Owner, 2026-08-15: *"a stat on editors dashboard that should be tracked are
-- canceled jobs, if theres an editor thats cancelling a lot of jobs I should get
-- notified"*.
--
-- ⚠️ THE GAP UNDERNEATH THAT REQUEST. Before this table there was NO editor-side
-- release path at all: an editor who claimed a job and could not do it had one
-- exit, which was to ghost it and let the 72h abandoned-claim sweep reclaim it.
-- "An editor who cancels a lot" was therefore not a measurable event, because
-- cancelling was not an action an editor could take. This table is the record of
-- the action; the action itself is `releaseEditRequestByEditor`.
--
-- ⚠️ PURELY ADDITIVE. One CREATE TABLE, its indexes, its FK and its RLS. No
-- column is dropped, no type is changed, no existing row is touched, and there
-- is NO BACKFILL — every EditRequest that exists today has zero issues, which is
-- the correct answer for all of them. `EditRequest.issues` in schema.prisma is a
-- RELATION field and emits no SQL on that table, so nothing about "EditRequest"
-- is altered here.
--
-- ⚠️ MONEY-FREE BY CONSTRUCTION. No pay, price or credit column, and no trigger.
-- The release path refuses outright on a job that already minted an
-- "EditorEarning" rather than trying to reverse one (see
-- lib/editor/requests.ts), so this table never has to describe a reversal.
--
-- ⚠️ IDEMPOTENT throughout, same convention as the rest of this tree: every
-- CREATE is guarded so a re-apply to a scratch/dev database that already has
-- these objects is a no-op, not a P3018. Replays cleanly from an empty database.
--
-- Applied to the LOCAL clone (ripple_dev @ localhost:5434) only. Never production.

-- ─── (1) THE ISSUE LEDGER ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "EditRequestIssue" (
  "id"            TEXT NOT NULL,
  "editRequestId" TEXT NOT NULL,
  -- EDITOR_RELEASE | CREATOR_CANCEL | EDITOR_ESCALATION. CHECK-constrained
  -- below, matching how "EditRequest"."status" is bounded.
  "kind"          TEXT NOT NULL,
  -- No FK, matching "EditRequestRevision"."requestedByUserId" and
  -- "PostRevisionEvent"."requestedByUserId" — the record of what someone did
  -- must survive their account being deleted, and the rate query filters on
  -- this column directly rather than joining "User".
  "actorUserId"   TEXT NOT NULL,
  -- A member of the bounded reason set for "kind" (lib/editor/issue-reasons.ts).
  -- NOT NULL: an alert cannot be raised on prose, so the code is the part that
  -- makes a release aggregatable.
  "reasonCode"    TEXT NOT NULL,
  -- The optional sentence; the server makes it mandatory only for "OTHER".
  "reasonNote"    TEXT,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "EditRequestIssue_pkey" PRIMARY KEY ("id")
);

-- The kind is a closed set. A CHECK rather than a Postgres ENUM for the same
-- reason "EditRequest"."status" is: adding a fourth kind later is an ALTER of a
-- constraint, not a type migration that locks the table.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequestIssue_kind_check'
      AND conrelid = to_regclass('public."EditRequestIssue"')
  ) THEN
    ALTER TABLE "EditRequestIssue"
      ADD CONSTRAINT "EditRequestIssue_kind_check"
      CHECK ("kind" IN ('EDITOR_RELEASE', 'CREATOR_CANCEL', 'EDITOR_ESCALATION'));
  END IF;
END
$$;

-- ⚠️ THE ROLLING-WINDOW RATE QUERY. "How many EDITOR_RELEASE rows does this
-- actor have since <date>" is asked by the editor's own dashboard tile AND by
-- the admin alert reconciler on every sweep tick, so it must be an index seek
-- rather than a scan of every issue ever raised.
CREATE INDEX IF NOT EXISTS "EditRequestIssue_actorUserId_kind_createdAt_idx"
  ON "EditRequestIssue" ("actorUserId", "kind", "createdAt");

-- One job's own history, newest last.
CREATE INDEX IF NOT EXISTS "EditRequestIssue_editRequestId_createdAt_idx"
  ON "EditRequestIssue" ("editRequestId", "createdAt");

-- The admin escalation queue: newest escalations first, across all editors.
CREATE INDEX IF NOT EXISTS "EditRequestIssue_kind_createdAt_idx"
  ON "EditRequestIssue" ("kind", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequestIssue_editRequestId_fkey'
      AND conrelid = to_regclass('public."EditRequestIssue"')
  ) THEN
    -- CASCADE: dropping a request drops the reasons raised on it. They are
    -- ABOUT the request and meaningless without it — unlike EditorEarning,
    -- which is about MONEY and therefore RESTRICTs.
    ALTER TABLE "EditRequestIssue"
      ADD CONSTRAINT "EditRequestIssue_editRequestId_fkey"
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
-- EditRequestRevision in 20260816090000.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  t text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH t IN ARRAY ARRAY['EditRequestIssue'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', t);
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', t);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', t);
    END IF;
  END LOOP;
END $$;
