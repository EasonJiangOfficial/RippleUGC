-- Editing requests: the standalone "send this video to an editor" loop.
-- Ported from the V2 branch on 2026-08-19, credit-free and marketplace-free.
--
-- WHAT THIS ADDS
--   EditRequest          one creator's request for one video to be edited
--   EditRequestAsset     the ingredient files handed over with the brief
--   EditRequestRevision  one remake round asked for on a delivered cut
--   EditRequestIssue     a reasoned exit or objection raised on the job
--
-- STRICTLY ADDITIVE. Every statement below is a CREATE TABLE, a CREATE INDEX,
-- an ADD FOREIGN KEY on one of those four NEW tables, or a CHECK constraint on
-- one of those four NEW tables. There is:
--   * no DROP of anything,
--   * no TRUNCATE,
--   * no ALTER of any pre-existing table, so not one existing column is added,
--     renamed, retyped or re-defaulted,
--   * no new enum (referenceVideoType reuses the existing ReferenceVideoType).
-- Four empty tables cannot be unsafe against live production rows: there are
-- none. The only pre-existing tables named at all are User, Campaign and
-- ScheduledPost, and only as FK TARGETS, which does not modify them.
--
-- THE CASCADE / SET NULL CHOICES, ON PURPOSE
--   creatorUserId  CASCADE  a deleted creator takes their own requests with them
--   editorUserId   SET NULL a deleted editor RELEASES the claim; the creator's
--                           request survives and returns to the pool
--   brandId        SET NULL a deleted org de-scopes the request, never deletes it
--   campaignId     SET NULL same
--   scheduledPostId SET NULL deleting a planner row must never destroy the
--                           editing request that produced its video
--   editRequestId  CASCADE  on all three child tables: dropping a request drops
--                           its own assets, revisions and issues. The stored
--                           BYTES are a separate concern (a storage sweep).
--
-- THE CHECK CONSTRAINTS AT THE BOTTOM are the last line of defence if a future
-- code path bypasses the server-side validators. Prisma's introspection is
-- blind to CHECK constraints, so they cause no `migrate diff` drift, exactly
-- like the partial unique indexes carried in the 2026-07-17 baseline. They are
-- deliberately NOT enums: `status` follows the EditTask / VaWarmupTask /
-- ScheduledPost.editorState free-form-String convention already in this schema,
-- and a String plus a CHECK can gain a value with a one-line constraint swap
-- instead of an ALTER TYPE that cannot run inside a transaction.
--
-- NOT PORTED FROM V2, DELIBERATELY (see prisma/schema.prisma for the same list):
--   * creditsCharged / refundedAt   credit accounting. There are no credits on
--                                   this branch and none arrive with this file.
--   * trialSubsidised + its index   editor-pay subsidy accounting.
--   * the EditorEarning relation    that model does not exist here and is not
--                                   being brought over.
--   * autoEdit / autoEditStage      an automated editing ENGINE that does not
--                                   exist. Per the owner, "auto editing" is the
--                                   human loop: the editor gets the video,
--                                   edits it, gives it back.
--   * batchGroupId + its index      groups a bulk send from a page this branch
--                                   does not have.
--   * the whole EditorProfile model marketplace scope, admin approval and the
--                                   editor application answers. The editing
--                                   loop on this branch is scoped by the
--                                   existing EditorAssignment instead.
--
-- WRITTEN, NOT APPLIED. Deploy is out-of-band, per prisma/migrations/README.md.

-- CreateTable
CREATE TABLE "EditRequest" (
    "id" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "brandId" TEXT,
    "campaignId" TEXT,
    "referenceVideoId" TEXT NOT NULL,
    "referenceVideoType" "ReferenceVideoType",
    "referenceVideoSnapshot" JSONB,
    "title" TEXT,
    "caption" TEXT,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "editorUserId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "deliveredAssetPath" TEXT,
    "deliveryNote" TEXT,
    "reclaimCount" INTEGER NOT NULL DEFAULT 0,
    "claimDeadlineAt" TIMESTAMP(3) NOT NULL,
    "deliveryDeadlineAt" TIMESTAMP(3),
    "scheduledPostId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EditRequestAsset" (
    "id" TEXT NOT NULL,
    "editRequestId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EditRequestAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EditRequestRevision" (
    "id" TEXT NOT NULL,
    "editRequestId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "note" TEXT NOT NULL,
    "requestedByUserId" TEXT NOT NULL,
    "supersededAssetPath" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EditRequestRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EditRequestIssue" (
    "id" TEXT NOT NULL,
    "editRequestId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "reasonNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EditRequestIssue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EditRequest_status_brandId_idx" ON "EditRequest"("status", "brandId");

-- CreateIndex
CREATE INDEX "EditRequest_status_createdAt_idx" ON "EditRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "EditRequest_status_claimDeadlineAt_idx" ON "EditRequest"("status", "claimDeadlineAt");

-- CreateIndex
CREATE INDEX "EditRequest_status_deliveryDeadlineAt_idx" ON "EditRequest"("status", "deliveryDeadlineAt");

-- CreateIndex
CREATE INDEX "EditRequest_editorUserId_status_idx" ON "EditRequest"("editorUserId", "status");

-- CreateIndex
CREATE INDEX "EditRequest_creatorUserId_status_idx" ON "EditRequest"("creatorUserId", "status");

-- CreateIndex
CREATE INDEX "EditRequest_scheduledPostId_idx" ON "EditRequest"("scheduledPostId");

-- CreateIndex
CREATE INDEX "EditRequestAsset_editRequestId_idx" ON "EditRequestAsset"("editRequestId");

-- CreateIndex
CREATE INDEX "EditRequestRevision_editRequestId_createdAt_idx" ON "EditRequestRevision"("editRequestId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EditRequestRevision_editRequestId_revisionNumber_key" ON "EditRequestRevision"("editRequestId", "revisionNumber");

-- CreateIndex
CREATE INDEX "EditRequestIssue_actorUserId_kind_createdAt_idx" ON "EditRequestIssue"("actorUserId", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "EditRequestIssue_editRequestId_createdAt_idx" ON "EditRequestIssue"("editRequestId", "createdAt");

-- CreateIndex
CREATE INDEX "EditRequestIssue_kind_createdAt_idx" ON "EditRequestIssue"("kind", "createdAt");

-- AddForeignKey
ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_editorUserId_fkey" FOREIGN KEY ("editorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditRequestAsset" ADD CONSTRAINT "EditRequestAsset_editRequestId_fkey" FOREIGN KEY ("editRequestId") REFERENCES "EditRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditRequestRevision" ADD CONSTRAINT "EditRequestRevision_editRequestId_fkey" FOREIGN KEY ("editRequestId") REFERENCES "EditRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditRequestIssue" ADD CONSTRAINT "EditRequestIssue_editRequestId_fkey" FOREIGN KEY ("editRequestId") REFERENCES "EditRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── Bounded string sets (invisible to Prisma introspection, no drift) ───────

-- EditRequest.status: the four lifecycle states.
--   AVAILABLE -> CLAIMED -> DELIVERED (terminal)
--   AVAILABLE -> CANCELLED (claim window expired, or the creator withdrew)
--   CLAIMED   -> AVAILABLE (delivery deadline missed: back to the pool FIRST)
--   CLAIMED   -> CANCELLED (it went stale a second time)
ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_status_check"
  CHECK ("status" IN ('AVAILABLE', 'CLAIMED', 'DELIVERED', 'CANCELLED'));

-- EditRequestAsset.kind: the ingredient file types. AUDIO is new to this repo;
-- no existing MIME allowlist covers sound effects.
ALTER TABLE "EditRequestAsset" ADD CONSTRAINT "EditRequestAsset_kind_check"
  CHECK ("kind" IN ('IMAGE', 'VIDEO', 'AUDIO'));

-- EditRequestIssue.kind: the three reasoned exits that share this table.
ALTER TABLE "EditRequestIssue" ADD CONSTRAINT "EditRequestIssue_kind_check"
  CHECK ("kind" IN ('EDITOR_RELEASE', 'CREATOR_CANCEL', 'EDITOR_ESCALATION'));

-- EditRequestRevision.revisionNumber is 1-based. The @@unique on
-- (editRequestId, revisionNumber) above is the concurrency guard; this is the
-- floor, so a bad allocator cannot write round 0 or a negative round.
ALTER TABLE "EditRequestRevision" ADD CONSTRAINT "EditRequestRevision_number_positive_check"
  CHECK ("revisionNumber" >= 1);

-- EditRequest.referenceVideoId must be NON-BLANK, not merely non-null.
-- Two docblocks (lib/editing/requests.ts, and the column comment in
-- prisma/schema.prisma) already promised "NOT NULL plus a non-blank CHECK" as
-- the third layer under the zod schema and the domain guard. The CHECK was
-- never written, so the promise was false and a whitespace-only reference would
-- have persisted. This is that layer.
ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_referenceVideoId_nonblank_check"
  CHECK (btrim("referenceVideoId") <> '');

-- ─── Row Level Security ──────────────────────────────────────────────────────
-- Required of every new table by prisma/__tests__/rls-new-table-guard.test.ts.
-- These four hold creator work product: what a creator asked to have edited, the
-- files they handed over, every remake they asked for, and every hand-back. The
-- app connects as the owner and is unaffected; this closes direct access by the
-- Supabase `anon` / `authenticated` roles, which must never read another
-- creator's footage or notes.
--
-- ENABLE always runs. The REVOKEs are guarded on role existence so a plain
-- Postgres (docker, CI, a fresh non-Supabase database) where `anon` and
-- `authenticated` do not exist still replays cleanly via `migrate deploy`.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EditRequest');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EditRequest'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EditRequest'); END IF;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EditRequestAsset');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EditRequestAsset'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EditRequestAsset'); END IF;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EditRequestRevision');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EditRequestRevision'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EditRequestRevision'); END IF;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EditRequestIssue');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EditRequestIssue'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EditRequestIssue'); END IF;
END $$;
