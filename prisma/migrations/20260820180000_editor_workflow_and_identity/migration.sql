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

-- Editor workflow depth + editor identity.
--
-- ⚠️ WRITTEN, NOT APPLIED. Apply deliberately, and never against a URL you have
-- not read:
--     DATABASE_URL=... DIRECT_URL=... npx prisma migrate deploy
--
-- ── STRICTLY ADDITIVE ────────────────────────────────────────────────────────
-- Four new tables, six new nullable columns on existing tables, one new
-- non-null column WITH a default that equals today's behaviour, and indexes.
-- NOTHING is dropped, NOTHING is retyped, and no existing column gains a
-- default. Every statement below is safe against a table that already holds
-- live rows.
--
-- ── WHAT THIS IS NOT ─────────────────────────────────────────────────────────
-- There is no `EditRequest` here and no table like it. Main deliberately
-- removed that family (#1367, #1374) and rebuilt editing on `ScheduledPost` +
-- `PostEditAsset`; the post IS the editing job. Re-introducing it would be a
-- second answer to "what is an editing job".
--
-- MONEY-FREE. No credit, balance, payout, earning, withdrawal or tax column,
-- and no foreign key to one.
--
-- ── THE TWO STATEMENTS THAT TAKE A LOCK ON A LIVE TABLE ──────────────────────
--   * `ALTER TABLE "User" ADD COLUMN ... BOOLEAN NOT NULL DEFAULT false` —
--     catalog-only on Postgres 11+ (a non-volatile default does not rewrite the
--     table), so this is a brief ACCESS EXCLUSIVE lock, not a rewrite.
--   * `CREATE UNIQUE INDEX ... ON "PostRevisionEvent"` — a real index build
--     holding ACCESS EXCLUSIVE. That table dates from 2026-07-10 and is small,
--     so the build is short. NOT written CONCURRENTLY on purpose:
--     `npm run build` runs `prisma migrate deploy` inside one transaction and
--     Postgres rejects CONCURRENTLY there (25001) — see
--     prisma/__tests__/manual-sql-concurrent-index.test.ts. If this table has
--     grown by the time this runs, move that ONE statement to prisma/manual/.

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "openToEditorApplications" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ScheduledPost" ADD COLUMN IF NOT EXISTS "batchGroupId" TEXT,
ADD COLUMN IF NOT EXISTS "editClaimDueAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "editDeadlineMissedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "editDeliveryDueAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PostRevisionEvent" ADD COLUMN IF NOT EXISTS "revisionNumber" INTEGER,
ADD COLUMN IF NOT EXISTS "supersededVideoId" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "PostEditDelivery" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "deliveredByUserId" TEXT,
    "videoId" TEXT,
    "kind" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "uploadedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostEditDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "EditorEscalation" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "brandId" TEXT,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "revisionNumber" INTEGER,
    "raisedByUserId" TEXT,
    "note" TEXT,
    "dedupeKey" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByUserId" TEXT,
    "resolutionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditorEscalation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "EditorProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "answers" JSONB,
    "portfolioUrl" TEXT,
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedByUserId" TEXT,
    "reviewNote" TEXT,
    "onboardingCompletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditorProfile_pkey" PRIMARY KEY ("id")
);

-- ⚠️ CREATE TABLE IF NOT EXISTS IS NOT ENOUGH HERE, AND THAT IS THE WHOLE POINT.
-- The EARLIER-SORTING V2 file 20260730010000_editor_marketplace creates a table
-- of the SAME NAME with DIFFERENT columns ("globalScope", "active",
-- "grantedByUserId", "grantedAt", …). On an empty database it runs first, the
-- CREATE above no-ops against ITS table, and
-- `CREATE INDEX "EditorProfile_status_appliedAt_idx"` then failed with
-- `42703 column "status" does not exist`.
--
-- prisma/schema.prisma keeps BOTH column sets on purpose ("ONE editor system" —
-- see the model's ORG-SIDE EDITOR REVIEW block), so the UNION is the intended
-- final state and these ADDs are how the table gets there whichever file won the
-- CREATE. Every one is a no-op against production, which already has them all.
ALTER TABLE "EditorProfile"
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS "answers" JSONB,
  ADD COLUMN IF NOT EXISTS "portfolioUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewedByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewNote" TEXT,
  ADD COLUMN IF NOT EXISTS "onboardingCompletedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE IF NOT EXISTS "EditorOrgApplication" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "editorUserId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "note" VARCHAR(1000),
    "decidedAt" TIMESTAMP(3),
    "decidedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditorOrgApplication_pkey" PRIMARY KEY ("id")
);

-- Same guard, same reason. This file is now the SOLE creator of this table (the
-- V2 twin in 20260815100000 was reduced to a comment — see its section (3) for
-- why the two shapes could not be unioned), but a developer database that
-- applied the OLD V2 file still carries ("orgId", "message") and would otherwise
-- reach the indexes below without ("brandId", "note"). No-op everywhere else.
ALTER TABLE "EditorOrgApplication"
  ADD COLUMN IF NOT EXISTS "brandId" TEXT,
  ADD COLUMN IF NOT EXISTS "editorUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS "note" VARCHAR(1000),
  ADD COLUMN IF NOT EXISTS "decidedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "decidedByUserId" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PostEditDelivery_scheduledPostId_revisionNumber_sortOrder_idx" ON "PostEditDelivery"("scheduledPostId", "revisionNumber", "sortOrder");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PostEditDelivery_deliveredByUserId_idx" ON "PostEditDelivery"("deliveredByUserId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "EditorEscalation_dedupeKey_key" ON "EditorEscalation"("dedupeKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EditorEscalation_brandId_status_createdAt_idx" ON "EditorEscalation"("brandId", "status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EditorEscalation_status_createdAt_idx" ON "EditorEscalation"("status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EditorEscalation_scheduledPostId_idx" ON "EditorEscalation"("scheduledPostId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "EditorProfile_userId_key" ON "EditorProfile"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EditorProfile_status_appliedAt_idx" ON "EditorProfile"("status", "appliedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EditorOrgApplication_brandId_status_createdAt_idx" ON "EditorOrgApplication"("brandId", "status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EditorOrgApplication_editorUserId_createdAt_idx" ON "EditorOrgApplication"("editorUserId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ScheduledPost_editClaimDueAt_idx" ON "ScheduledPost"("editClaimDueAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ScheduledPost_editDeliveryDueAt_idx" ON "ScheduledPost"("editDeliveryDueAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ScheduledPost_userId_batchGroupId_idx" ON "ScheduledPost"("userId", "batchGroupId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PostRevisionEvent_scheduledPostId_revisionNumber_key" ON "PostRevisionEvent"("scheduledPostId", "revisionNumber");

-- AddForeignKey
-- `ADD CONSTRAINT` takes no IF NOT EXISTS, so each is guarded on pg_constraint —
-- the same idiom the V2-side files use. "EditorProfile_userId_fkey" is created by
-- 20260730010000_editor_marketplace, so on an empty database it already exists by
-- the time this runs; on production every one of these already exists. No-op.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'PostEditDelivery_scheduledPostId_fkey'
      AND conrelid = to_regclass('public."PostEditDelivery"')
  ) THEN
    ALTER TABLE "PostEditDelivery"
      ADD CONSTRAINT "PostEditDelivery_scheduledPostId_fkey"
      FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'PostEditDelivery_deliveredByUserId_fkey'
      AND conrelid = to_regclass('public."PostEditDelivery"')
  ) THEN
    ALTER TABLE "PostEditDelivery"
      ADD CONSTRAINT "PostEditDelivery_deliveredByUserId_fkey"
      FOREIGN KEY ("deliveredByUserId") REFERENCES "User"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEscalation_scheduledPostId_fkey'
      AND conrelid = to_regclass('public."EditorEscalation"')
  ) THEN
    ALTER TABLE "EditorEscalation"
      ADD CONSTRAINT "EditorEscalation_scheduledPostId_fkey"
      FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorProfile_userId_fkey'
      AND conrelid = to_regclass('public."EditorProfile"')
  ) THEN
    ALTER TABLE "EditorProfile"
      ADD CONSTRAINT "EditorProfile_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorOrgApplication_brandId_fkey'
      AND conrelid = to_regclass('public."EditorOrgApplication"')
  ) THEN
    ALTER TABLE "EditorOrgApplication"
      ADD CONSTRAINT "EditorOrgApplication_brandId_fkey"
      FOREIGN KEY ("brandId") REFERENCES "User"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorOrgApplication_editorUserId_fkey'
      AND conrelid = to_regclass('public."EditorOrgApplication"')
  ) THEN
    ALTER TABLE "EditorOrgApplication"
      ADD CONSTRAINT "EditorOrgApplication_editorUserId_fkey"
      FOREIGN KEY ("editorUserId") REFERENCES "User"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;


-- ─────────────────────────────────────────────────────────────────────────────
-- PARTIAL UNIQUE INDEX — the double-submit guard on org applications.
--
-- Prisma cannot express a partial unique, so it lives here (the same reason
-- EditBreak's one-open-break index and ScheduledPost's VA-grid slot index are
-- raw SQL). It constrains only OPEN applications: an editor who was declined
-- may apply to that org again later, while a double-click still loses with a
-- P2002 the route reports as "already applied".
--
-- A plain UNIQUE (brandId, editorUserId) — which is what V2 uses — would turn
-- one decline into a permanent bar on that editor ever applying to that org.
CREATE UNIQUE INDEX IF NOT EXISTS "EditorOrgApplication_brand_editor_pending_key"
  ON "EditorOrgApplication" ("brandId", "editorUserId")
  WHERE "status" = 'PENDING';

-- ─────────────────────────────────────────────────────────────────────────────
-- ROW LEVEL SECURITY — mandatory for every table created after the 2026-07-17
-- baseline, in the SAME migration that creates it. The baseline's catalog scan
-- ran at ITS apply time and cannot cover a later table, so a new table would
-- otherwise deploy with RLS DISABLED and be exposed through the Supabase anon
-- PostgREST API. See docs/SECURITY.md and
-- prisma/__tests__/rls-new-table-guard.test.ts.
--
-- These four tables carry a creator's private footage keys, an editor's
-- application answers and org-private triage notes. The only readers are route
-- handlers that fence on session ownership and on requireEditor(); nothing
-- reaches them through PostgREST, so anon/authenticated get nothing. The
-- service-role Prisma client bypasses RLS as usual.
--
-- Idempotent: ENABLE ROW LEVEL SECURITY on an already-enabled table is a no-op,
-- and REVOKE of a privilege that is not held is a no-op.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'PostEditDelivery');
  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EditorEscalation');
  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EditorProfile');
  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EditorOrgApplication');

  IF has_anon THEN
    REVOKE ALL ON TABLE public."PostEditDelivery"     FROM anon;
    REVOKE ALL ON TABLE public."EditorEscalation"     FROM anon;
    REVOKE ALL ON TABLE public."EditorProfile"        FROM anon;
    REVOKE ALL ON TABLE public."EditorOrgApplication" FROM anon;
  END IF;
  IF has_auth THEN
    REVOKE ALL ON TABLE public."PostEditDelivery"     FROM authenticated;
    REVOKE ALL ON TABLE public."EditorEscalation"     FROM authenticated;
    REVOKE ALL ON TABLE public."EditorProfile"        FROM authenticated;
    REVOKE ALL ON TABLE public."EditorOrgApplication" FROM authenticated;
  END IF;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- ponytail: no CHECK constraint bounding the `status` / `reason` / `kind`
-- strings, unlike V2. The allowlists live in code (lib/editor/*), which is
-- where every writer already goes through, and V2's own experience is the
-- argument against: its admin re-pool had to reuse a wrong reason code because
-- adding a new one meant shipping a migration. Add CHECKs if a writer is ever
-- found bypassing the modules.
