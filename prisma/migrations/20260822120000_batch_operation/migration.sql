-- ⚠️ EVERY CREATE BELOW IS IDEMPOTENT, AND THAT IS LOAD-BEARING.
--
-- The 2026-08-26 catch-up merge brought BOTH authorings of these features into
-- one chain: this main-side migration, and an EARLIER-SORTING V2 migration that
-- creates the same objects. `prisma migrate deploy` applies in DIRECTORY-NAME
-- order, so on an EMPTY database the V2 file runs first and this one then hit
-- `42701 column "openToEditorApplications" of relation "User" already exists`
-- (P3018), which then P3009-blocks every later migration. Reproduced against a
-- real Postgres on 2026-08-26, not inferred.
--
-- The V2 files are already fully idempotent; this side was not. Guarding here
-- makes the chain replay from zero in EITHER order, which is what
-- `prisma/__tests__/migration-apply-order.adversarial.test.ts` enforces.
--
-- ⛳ Production has ALREADY APPLIED this migration (verified read-only against
-- `_prisma_migrations`), and the V2-side twin is still PENDING there. Adding a
-- guard changes no applied schema: every statement here is a no-op against a
-- database that already has these objects.

-- BatchOperation — the anti-duplication claim behind POST /api/posts/batch-plan.
--
-- STRICTLY ADDITIVE: one new table, three indexes, two FKs, one CHECK. No column
-- on any existing table is dropped, retyped, or given a new default, and no
-- required column is added to a table that already holds rows.
--
-- WHY IT EXISTS: a batch stages up to 50 clips behind ONE press. If the response
-- is lost the browser cannot tell "never landed" from "committed, answer lost",
-- so a Retry would mint 50 duplicate planner rows. The unique key below is
-- claimed inside the SAME transaction as the ScheduledPost rows, so the claim
-- and the rows commit together and a replay returns the ORIGINAL post.
--
-- ⚠️ NOT APPLIED. Apply with:
--   DATABASE_URL=... DIRECT_URL=... npx prisma migrate deploy

-- CreateTable
CREATE TABLE IF NOT EXISTS "BatchOperation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "flow" TEXT NOT NULL,
    "batchRunId" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BatchOperation_pkey" PRIMARY KEY ("id")
);

-- The EARLIER-SORTING V2 file 20260814120000_editor_self_signup_and_batch_operation
-- creates a "BatchOperation" of its own (same columns plus "editRequestId", which
-- prisma/schema.prisma also keeps). On an empty database it wins the CREATE, so
-- these ADDs are what guarantee this file's own columns exist either way. All
-- no-ops against production, which already has this table.
ALTER TABLE "BatchOperation"
  ADD COLUMN IF NOT EXISTS "userId" TEXT,
  ADD COLUMN IF NOT EXISTS "flow" TEXT,
  ADD COLUMN IF NOT EXISTS "batchRunId" TEXT,
  ADD COLUMN IF NOT EXISTS "ref" TEXT,
  ADD COLUMN IF NOT EXISTS "postId" TEXT,
  ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- ⛳ THE WHOLE MECHANISM. A second attempt under the same identity cannot insert.
-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "BatchOperation_userId_flow_batchRunId_ref_key" ON "BatchOperation"("userId", "flow", "batchRunId", "ref");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "BatchOperation_userId_idx" ON "BatchOperation"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "BatchOperation_postId_idx" ON "BatchOperation"("postId");

-- A typo'd flow string would silently open a SECOND identity namespace and
-- defeat the unique key it is half of, so the set is closed in the database and
-- not only in Zod.
--
-- ⚠️ THE ALLOWLIST IS THE UNION OF BOTH AUTHORINGS, AND IT HAS TO BE. The V2
-- file 20260814120000 adds a SECOND check on this table,
-- "BatchOperation_flow_allowed". Two CHECKs on one column INTERSECT, so the
-- narrower pair this file originally shipped — ('batch-plan','batch-handoff')
-- here against ('batch-post','batch-plan') there — left 'batch-plan' as the only
-- insertable flow on any database that has both, while `BatchFlow` in
-- lib/idempotency/batch-operations.ts is "batch-post" | "batch-plan" |
-- "draft-create". Both files now name the same four strings, so the
-- intersection equals the union and no writer is silently locked out.
-- Widening only: nothing that inserts today stops inserting.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'BatchOperation_flow_check'
      AND conrelid = to_regclass('public."BatchOperation"')
  ) THEN
    ALTER TABLE "BatchOperation"
      ADD CONSTRAINT "BatchOperation_flow_check"
      CHECK ("flow" IN ('batch-plan', 'batch-post', 'batch-handoff', 'draft-create'));
  END IF;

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

  -- Cascade on purpose: a creator who DELETES the planner row has withdrawn it, so
  -- a later retry of that batch should be free to re-create it. A claim outliving
  -- its row would return a dangling postId forever.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'BatchOperation_postId_fkey'
      AND conrelid = to_regclass('public."BatchOperation"')
  ) THEN
    ALTER TABLE "BatchOperation"
      ADD CONSTRAINT "BatchOperation_postId_fkey"
      FOREIGN KEY ("postId") REFERENCES "ScheduledPost"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- RLS (post-baseline tables must enable in the same migration — see docs/SECURITY.md).
-- These rows name a creator's private planner activity: the only reader is the
-- batch-plan route handler, which fences on the session userId. Nothing reaches
-- this table through PostgREST, so anon/authenticated get nothing.
-- Idempotent: ENABLE ROW LEVEL SECURITY on an RLS-enabled table is a no-op, and a
-- REVOKE of a privilege that is not held is a no-op.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'BatchOperation');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'BatchOperation');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'BatchOperation');
  END IF;
END $$;
