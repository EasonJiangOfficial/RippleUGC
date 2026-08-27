-- Ripple V2 — SELF-SERVE EDITOR SIGNUP + MANUAL APPROVAL, EVERY EDITOR IN THE
-- GENERAL RIPPLE POOL, AND THE DURABLE BATCH-OPERATION IDENTITY.
--
-- ⚠️ EVERY STATEMENT BELOW IS IDEMPOTENT, AND THAT IS LOAD-BEARING — not a
-- style preference. `20260803090000_discord_member_provisioning` in this same
-- tree is the cautionary tale: it re-adds columns that `main`'s own
-- 20260809140000_discord_user_link already created, sorts EARLIER, and would
-- abort the entire V2 cutover with P3018 on a bare `ADD COLUMN`. So: every
-- ADD COLUMN is IF NOT EXISTS, every CREATE is IF NOT EXISTS, every constraint
-- is pg_constraint-guarded, and every backfill is written so a second run
-- changes nothing.
--
-- Applied to the LOCAL clone (ripple_dev @ localhost:5434) only. Never
-- production.
--
-- ═══ WHAT THE OWNER ASKED FOR (2026-08-11) ═════════════════════════════════
-- Verbatim: *"For editors… they should be able to just sign up to Ripple and
-- then start editing… Right now just make them the editor accounts so they can
-- sign up and then I manually approve them."* And: *"All the editors on the
-- platform should be already included in general for Ripple… All the editors
-- currently should still be assigned to their brand or community but they
-- should also be general editors for Ripple as well. Don't limit them."*
--
-- ⛔ EXPLICITLY DEFERRED by the same ruling and NOT built here: example-video
-- portfolio submission and its review flow ("I'll build that out later").

-- ─── (1) THE APPROVAL GATE ──────────────────────────────────────────────────
-- NULL ⇒ applied, not yet approved: the row is VISIBLE to the owner and grants
-- NOTHING. Set ⇒ approved.
--
-- A separate column from `active` on purpose. `active = false` already means
-- REVOKED, and a revoked editor and a never-yet-approved applicant must stay
-- distinguishable — overloading `active` would have erased that distinction and
-- silently reclassified every future revocation as "awaiting review".
ALTER TABLE "EditorProfile"
  ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);

-- ─── (2) THE GENERAL RIPPLE POOL IS NOW THE FLOOR, NOT THE UPGRADE ─────────
-- The column default flips FALSE → TRUE. The old default (and the prose that
-- justified it as "conservative") predates the owner's "don't limit them".
ALTER TABLE "EditorProfile"
  ALTER COLUMN "globalScope" SET DEFAULT true;

-- ─── (3) BACKFILL A: EXISTING PROFILES KEEP WORKING, AND GAIN THE POOL ─────
-- ⚠️ THE ORDER OF THESE TWO BACKFILLS IS NOT ARBITRARY. This one runs FIRST so
-- that (3) only ever sees profiles that predate this migration, and (4) only
-- ever creates profiles that have none.
--
-- Existing profiles were ADMIN-GRANTED, so they are approved BY DEFINITION.
-- Stamping `approvedAt` here is what stops the new gate from silently demoting
-- every working editor into "pending" and taking their work away — the single
-- most damaging thing this migration could get wrong.
--
-- `grantedAt` is the truthful approval instant (it is when the admin granted);
-- COALESCE to now() only because it is cheap to defend.
--
-- ⚠️ `"grantedByUserId" IS NOT NULL` IS THE REPLAY GUARD, AND IT IS NOT
-- COSMETIC. `WHERE "approvedAt" IS NULL` alone is idempotent only until the
-- first self-serve applicant exists — after that, re-running this file by hand
-- (`prisma db execute`) would APPROVE EVERY PENDING APPLICANT in one statement.
-- A non-null `grantedByUserId` is precisely "an admin wrote this row", which is
-- exactly the population this backfill is about; a self-signup row carries NULL
-- there and can never be swept up.
--
-- The one row shape this predicate skips is a legacy profile whose
-- `grantedByUserId` is NULL (the column's docblock reserves NULL for an earlier
-- backfill). Measured on the production clone 2026-08-11: `EditorProfile` holds
-- ZERO rows, so no such row exists in any environment and skipping it demotes
-- nobody. If one is ever found, approve it from the admin editors tab.
UPDATE "EditorProfile"
   SET "approvedAt" = COALESCE("grantedAt", CURRENT_TIMESTAMP)
 WHERE "approvedAt" IS NULL
   AND "grantedByUserId" IS NOT NULL;

-- "Don't limit them" — every pre-existing editor joins the general pool. Their
-- BrandTeamMember seat is NOT touched, so their org attachment is unchanged and
-- this is purely additive ("both": a brand/community seat AND global reach).
--
-- ⚠️ DELIBERATELY UNGUARDED, unlike the approval backfill above, and the
-- asymmetry is the point. A hand-replay of this statement would undo a later
-- ADMIN DOWNGRADE (globalScope back to false) — a visible, one-click-reversible
-- state in the admin editors tab, and one that restores the owner's own stated
-- default. A hand-replay of an unguarded approval backfill would let a stranger
-- into the marketplace. Only the second is worth a predicate.
UPDATE "EditorProfile"
   SET "globalScope" = true
 WHERE "globalScope" = false;

-- ─── (4) BACKFILL B: THE EDITORS WHO HAD NO PROFILE AT ALL ─────────────────
-- ⚠️ THIS IS THE ONE THAT ACTUALLY MOVES ROWS, AND IT WOULD HAVE BEEN MISSED BY
-- READING THE SCHEMA ALONE. Measured against the production clone on
-- 2026-08-11: `EditorProfile` holds ZERO rows, while TWO BrandTeamMember seats
-- carry role EDITOR / HEAD_EDITOR — both in COMMUNITY orgs. So "all the editors
-- currently on the platform" are seat-holders with no marketplace profile, and
-- backfilling only the EditorProfile table would have backfilled nothing.
--
-- Community editors need no new modelling: a community IS a User with
-- role=BRAND + orgType=COMMUNITY, and its editors are ordinary BrandTeamMember
-- rows — the same shape brand editors use. That is why this reads one table.
--
-- approvedAt = the seat's invitedAt: they were vetted by the org that seated
-- them, so they arrive APPROVED and can claim immediately. grantedByUserId
-- stays NULL, which the column's own docblock already reserves for exactly this
-- ("Null only for rows created by the migration backfill of pre-existing editor
-- seats").
--
-- ON CONFLICT DO NOTHING against the userId unique index + the DISTINCT ON make
-- this safe for a user holding two editor seats and safe to replay.
INSERT INTO "EditorProfile" (
  "id", "userId", "globalScope", "active", "emailOnNewJobs",
  "grantedByUserId", "grantedAt", "approvedAt", "createdAt", "updatedAt"
)
SELECT DISTINCT ON (m."userId")
       gen_random_uuid()::text,
       m."userId",
       true,
       true,
       true,
       NULL,
       m."invitedAt",
       m."invitedAt",
       CURRENT_TIMESTAMP,
       CURRENT_TIMESTAMP
  FROM "BrandTeamMember" m
 WHERE m."role" IN ('EDITOR', 'HEAD_EDITOR')
   AND NOT EXISTS (
     SELECT 1 FROM "EditorProfile" p WHERE p."userId" = m."userId"
   )
 ORDER BY m."userId", m."invitedAt" ASC, m."id" ASC
ON CONFLICT ("userId") DO NOTHING;

-- ─── (5) THE DURABLE BATCH-OPERATION IDENTITY ──────────────────────────────
-- The follow-up lib/idempotency/batch-operations.ts names in its own header,
-- approved by the owner separately. Today batch idempotency is a 15-minute
-- Redis lease; a process that dies between the Postgres commit and the lease
-- upgrade lets the sentinel expire, and the next retry creates a SECOND post
-- with a SECOND debit. This row is written INSIDE the same transaction as the
-- post, so the association survives any process death.
--
-- ⚠️ THE UNIQUE KEY CARRIES `flow`, DELIBERATELY WIDER THAN THE THREE COLUMNS
-- QUOTED IN THAT HEADER. `batchRunId` is optional (BatchPlanPanel mints none and
-- the key degrades to "-"), and `ref` restarts per panel, so a 3-column key
-- would let a batch-PLAN item collide with a batch-POST item of the same ref and
-- answer the second one as a replay — silently DROPPING a post the creator
-- asked for. The Redis key already namespaces by flow (`bop:${flow}:…`); the two
-- must not disagree. Strictly more protective, never less.
CREATE TABLE IF NOT EXISTS "BatchOperation" (
  "id"            TEXT NOT NULL,
  "userId"        TEXT NOT NULL,
  "flow"          TEXT NOT NULL,
  "batchRunId"    TEXT NOT NULL,
  "ref"           TEXT NOT NULL,
  "postId"        TEXT NOT NULL,
  "editRequestId" TEXT,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BatchOperation_pkey" PRIMARY KEY ("id")
);

-- THE CONSTRAINT THE WHOLE THING RESTS ON. Without it this table is a log; with
-- it, the second insert of the same logical item physically cannot commit.
CREATE UNIQUE INDEX IF NOT EXISTS "BatchOperation_userId_flow_batchRunId_ref_key"
  ON "BatchOperation" ("userId", "flow", "batchRunId", "ref");

CREATE INDEX IF NOT EXISTS "BatchOperation_userId_idx"
  ON "BatchOperation" ("userId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'BatchOperation_userId_fkey'
      AND conrelid = to_regclass('public."BatchOperation"')
  ) THEN
    ALTER TABLE "BatchOperation"
      ADD CONSTRAINT "BatchOperation_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  -- Bounded vocabulary, matching BatchFlow in lib/idempotency/batch-operations.ts.
  -- A third flow appearing here by raw SQL would share a namespace with one of
  -- these two and re-open the collision the `flow` column exists to prevent.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'BatchOperation_flow_allowed'
      AND conrelid = to_regclass('public."BatchOperation"')
  ) THEN
    ALTER TABLE "BatchOperation"
      ADD CONSTRAINT "BatchOperation_flow_allowed"
      -- ⚠️ WIDENED 2026-08-26 to match "BatchOperation_flow_check" in the
      -- main-side twin 20260822120000_batch_operation. Two CHECKs on one column
      -- INTERSECT: while these two lists disagreed, a database carrying both
      -- accepted only 'batch-plan'. Both now name the same four strings.
      CHECK ("flow" IN ('batch-plan', 'batch-post', 'batch-handoff', 'draft-create'));
  END IF;
END
$$;

-- ═══ ROW LEVEL SECURITY FOR THE NEW TABLE (REQUIRED — docs/SECURITY.md) ════
-- The catalog-wide RLS enablement in 20260717000000_baseline ran its scan at ITS
-- apply time, before this table existed, and Prisma runs each migration exactly
-- once — so without this block the table would deploy with RLS DISABLED and be
-- exposed via the Supabase anon PostgREST API. It maps a user id to the posts
-- they created; an anon WRITE path would be worse still, since forging a row
-- makes a creator's legitimate post read as an already-committed replay and
-- silently swallows it.
--
-- Copies the baseline's role-existence-guarded idiom verbatim so a plain
-- Postgres (docker/CI) without `anon`/`authenticated` still replays cleanly.
-- No POLICY, deliberately: RLS on with no policy leaves the table readable only
-- by the owner/bypassrls role the app connects as.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  t text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH t IN ARRAY ARRAY['BatchOperation'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', t);
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', t);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', t);
    END IF;
  END LOOP;
END $$;
