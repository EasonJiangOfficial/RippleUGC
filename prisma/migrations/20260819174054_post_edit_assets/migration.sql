-- PostEditAsset — the multi-file editor hand-off.
--
-- STRICTLY ADDITIVE: one new table, one index, one FK. No column on any
-- existing table is dropped, retyped, or given a new default.
--
-- ⚠️ NOT APPLIED. Apply with:
--   DATABASE_URL=... DIRECT_URL=... npx prisma migrate deploy

-- CreateTable
CREATE TABLE "PostEditAsset" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "uploadedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostEditAsset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PostEditAsset_scheduledPostId_sortOrder_idx" ON "PostEditAsset"("scheduledPostId", "sortOrder");

-- AddForeignKey
ALTER TABLE "PostEditAsset" ADD CONSTRAINT "PostEditAsset_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS (post-baseline tables must enable in the same migration — see docs/SECURITY.md).
-- These rows name a creator's private footage: the only readers are the two route
-- handlers, which fence on session ownership and on requireEditor().creatorUserIds.
-- Nothing reaches this table through PostgREST, so anon/authenticated get nothing.
-- Idempotent: ENABLE ROW LEVEL SECURITY on an RLS-enabled table is a no-op, and a
-- REVOKE of a privilege that is not held is a no-op.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'PostEditAsset');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'PostEditAsset');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'PostEditAsset');
  END IF;
END $$;
