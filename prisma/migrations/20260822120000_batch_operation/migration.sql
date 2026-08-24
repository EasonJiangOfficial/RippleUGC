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
CREATE TABLE "BatchOperation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "flow" TEXT NOT NULL,
    "batchRunId" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BatchOperation_pkey" PRIMARY KEY ("id")
);

-- ⛳ THE WHOLE MECHANISM. A second attempt under the same identity cannot insert.
-- CreateIndex
CREATE UNIQUE INDEX "BatchOperation_userId_flow_batchRunId_ref_key" ON "BatchOperation"("userId", "flow", "batchRunId", "ref");

-- CreateIndex
CREATE INDEX "BatchOperation_userId_idx" ON "BatchOperation"("userId");

-- CreateIndex
CREATE INDEX "BatchOperation_postId_idx" ON "BatchOperation"("postId");

-- A typo'd flow string would silently open a SECOND identity namespace and
-- defeat the unique key it is half of, so the set is closed in the database and
-- not only in Zod. "batch-plan" is the only writer today; "batch-handoff" is
-- admitted because lib/planner/batch-handoff.ts documents this exact claim as
-- the thing it is waiting for, and admitting it here costs nothing.
ALTER TABLE "BatchOperation" ADD CONSTRAINT "BatchOperation_flow_check" CHECK ("flow" IN ('batch-plan', 'batch-handoff'));

-- AddForeignKey
ALTER TABLE "BatchOperation" ADD CONSTRAINT "BatchOperation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Cascade on purpose: a creator who DELETES the planner row has withdrawn it, so
-- a later retry of that batch should be free to re-create it. A claim outliving
-- its row would return a dangling postId forever.
-- AddForeignKey
ALTER TABLE "BatchOperation" ADD CONSTRAINT "BatchOperation_postId_fkey" FOREIGN KEY ("postId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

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
