-- Editing marketplace (Ripple V2, owner spec Q12–Q15) — domain core.
--
-- HAND-WRITTEN. `prisma migrate dev` was NEVER run to author this file: the
-- repo-root `.env.local` points at the PRODUCTION database, so `migrate dev`
-- (or `db push`, or `migrate reset`) from a dev machine would mutate
-- production. The DDL below was cross-checked against
--   prisma migrate diff --from-schema-datamodel <schema@b4e792c7> \
--                       --to-schema-datamodel  prisma/schema.prisma --script
-- (a pure file-to-file diff — it opens NO database connection), then made
-- idempotent and given RLS + CHECK constraints by hand. It was then REPLAYED
-- FROM AN EMPTY DATABASE on a throwaway pgvector:pg16 container (never a real
-- database), which was removed afterwards.
--
-- ─── APPLY ORDER (prisma/__tests__/migration-apply-order.adversarial.test.ts) ──
-- `prisma migrate deploy` applies migrations in DIRECTORY-NAME (lexicographic)
-- order, NOT merge order. `20260730010000_editor_marketplace` sorts strictly
-- AFTER `20260730000000_hyper_credits` (which this migration does NOT depend on
-- structurally, but which owns the credit tables this feature CHARGES against)
-- and after the current last migration `20260729211017_attach_org_resources`.
-- The only pre-existing objects it REFERENCEs are "User", "Campaign", and the
-- "ReferenceVideoType" enum — all created by the 2026-07-17 baseline. So the
-- chain still replays from an EMPTY database. Do not rename this directory to
-- anything that sorts earlier.
--
-- ─── WHY EVERY STATEMENT IS IDEMPOTENT ────────────────────────────────────
-- Not strictly required for a brand-new migration, but this file lives on a
-- long-lived local branch (`v2/editor-marketplace-core`) that will be applied to
-- scratch/dev databases repeatedly while the rest of the V2 epic is built.
-- Postgres has NO `ADD CONSTRAINT IF NOT EXISTS` (and no `CREATE TYPE IF NOT
-- EXISTS`, though this migration creates no type), so constraints are guarded on
-- pg_constraint by hand; everything else uses a native `IF NOT EXISTS`.
--
-- ─── NO ENUM IS CREATED, AND NO ENUM VALUE IS ADDED ───────────────────────
-- Deliberate. `EditRequest.status` and `EditorEarning.status` are free-form
-- TEXT bounded by CHECK constraints, matching the existing
-- EditTask.status / VaWarmupTask.status / ScheduledPost.editorState convention.
-- That also sidesteps the `ALTER TYPE ... ADD VALUE` transactional restriction
-- entirely (a value added inside a transaction cannot be USED until it commits),
-- which is what bit the LITE addition in 20260730000000_hyper_credits.
--
-- ─── NOT-SCHEMA-REPRESENTABLE OBJECTS CREATED HERE ────────────────────────
-- The CHECK constraints in §5 are invisible to Prisma's introspection/diff (so
-- they cause NO drift), which also means a future regeneration of
-- `20260717000000_baseline` MUST re-append them by hand — see
-- prisma/migrations/README.md §"Non-schema-representable objects". They are the
-- last line of defence that survives a future code path bypassing
-- lib/editor/requests.ts entirely — most importantly the one that makes Q12.3's
-- "a reference video is REQUIRED" true at the DATABASE level, not merely in a
-- route handler.

-- ════════════════════════════════════════════════════════════════════════
-- 1) EditorProfile — the marketplace SCOPE dimension (spec Q15).
--
--    Scope is SEPARATE from org seat membership: a GLOBAL editor is not
--    modelled as a member of every org (lib/team/provision.ts forbids a
--    confined staff seat in more than one org, so that modelling is not even
--    expressible). A global editor holds exactly ONE seat — in the Ripple
--    platform org — and this table carries their REACH.
-- ════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "EditorProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "globalScope" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "grantedByUserId" TEXT,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditorProfile_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EditorProfile_userId_key" ON "EditorProfile"("userId");
CREATE INDEX IF NOT EXISTS "EditorProfile_globalScope_active_idx" ON "EditorProfile"("globalScope", "active");

-- ════════════════════════════════════════════════════════════════════════
-- 2) EditRequest — one creator's request for one video (spec Q12).
--
--    `referenceVideoId` is NOT NULL: Q12.3's "the creator needs to have a
--    reference video attached... or else they won't send it", enforced by the
--    DATABASE and not only by the route. No FK on it, matching
--    ScheduledPost.referenceVideoId — the TrendVideo / PublicCreatorVideo
--    source row can be deleted by ingestion churn.
-- ════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "EditRequest" (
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
    "creditsCharged" INTEGER NOT NULL DEFAULT 0,
    "claimDeadlineAt" TIMESTAMP(3) NOT NULL,
    "deliveryDeadlineAt" TIMESTAMP(3),
    "refundedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditRequest_pkey" PRIMARY KEY ("id")
);

-- BRAND-scoped pool read.
CREATE INDEX IF NOT EXISTS "EditRequest_status_brandId_idx" ON "EditRequest"("status", "brandId");
-- GLOBAL pool read (all Ripple creators, oldest first).
CREATE INDEX IF NOT EXISTS "EditRequest_status_createdAt_idx" ON "EditRequest"("status", "createdAt");
-- Q14 timer 1: the unclaimed-past-the-window sweep.
CREATE INDEX IF NOT EXISTS "EditRequest_status_claimDeadlineAt_idx" ON "EditRequest"("status", "claimDeadlineAt");
-- Q14 timer 2: the claimed-then-abandoned sweep.
CREATE INDEX IF NOT EXISTS "EditRequest_status_deliveryDeadlineAt_idx" ON "EditRequest"("status", "deliveryDeadlineAt");
-- Editor board ("my claimed") / creator board ("my requests").
CREATE INDEX IF NOT EXISTS "EditRequest_editorUserId_status_idx" ON "EditRequest"("editorUserId", "status");
CREATE INDEX IF NOT EXISTS "EditRequest_creatorUserId_status_idx" ON "EditRequest"("creatorUserId", "status");

-- ════════════════════════════════════════════════════════════════════════
-- 3) EditRequestAsset — the INGREDIENT bundle (images / videos / sound
--    effects). Nothing in the repo modelled "N files belonging to one edit
--    request" before this.
-- ════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "EditRequestAsset" (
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

CREATE INDEX IF NOT EXISTS "EditRequestAsset_editRequestId_idx" ON "EditRequestAsset"("editRequestId");

-- ════════════════════════════════════════════════════════════════════════
-- 4) EditorEarning — RECORDED, NEVER PAID (spec Q13).
--
--    ⚠️ THIS IS NOT ESCROW AND MUST NEVER BECOME IT. EscrowAccount /
--    EscrowLedgerEntry model BRAND-FUNDED CREATOR earnings (Ripple holding a
--    third party's money — the CA escrow-licensing exposure behind the
--    standing "do not flip PAYMENT_MODE" constraint). Paying an editor out of
--    Ripple's OWN revenue for services rendered is an ordinary contractor
--    payment. Mixing them corrupts both audits, so editor pay gets its own
--    table and this migration does not touch a single escrow object.
--
--    `editRequestId` UNIQUE is what makes recording IDEMPOTENT — a retried
--    delivery transition collides (P2002) instead of paying twice.
-- ════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "EditorEarning" (
    "id" TEXT NOT NULL,
    "editorUserId" TEXT NOT NULL,
    "editRequestId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "rateVersion" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'RECORDED',
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditorEarning_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EditorEarning_editRequestId_key" ON "EditorEarning"("editRequestId");
CREATE INDEX IF NOT EXISTS "EditorEarning_editorUserId_status_idx" ON "EditorEarning"("editorUserId", "status");
CREATE INDEX IF NOT EXISTS "EditorEarning_status_recordedAt_idx" ON "EditorEarning"("status", "recordedAt");

-- ════════════════════════════════════════════════════════════════════════
-- 5) Foreign keys. Postgres has no `ADD CONSTRAINT IF NOT EXISTS`, so each is
--    guarded on pg_constraint, matched on (conname, conrelid) because
--    constraint names are unique per TABLE not per schema. to_regclass (not
--    ::regclass) so a missing table yields NULL instead of raising.
--
--    onDelete rationale:
--      EditorProfile.userId          CASCADE  — no editor, no scope row.
--      EditorProfile.grantedByUserId SET NULL — deleting an admin must never
--                                               cascade away a working editor.
--      EditRequest.creatorUserId     CASCADE  — the creator owns the request.
--      EditRequest.editorUserId      SET NULL — mirrors EditTask.editor: a
--                                               deleted editor RELEASES the
--                                               claim rather than destroying
--                                               the creator's paid-for request.
--      EditRequest.brandId           SET NULL — an org going away degrades the
--                                               request to global, never
--                                               deletes paid work.
--      EditRequest.campaignId        SET NULL — matches EditTask.campaign.
--      EditRequestAsset.editRequestId CASCADE — ingredients belong to the row.
--      EditorEarning.editorUserId    CASCADE  — an accrual for a deleted editor
--                                               has no payee.
--      EditorEarning.editRequestId   RESTRICT — deleting a request that owes an
--                                               editor money must FAIL LOUDLY,
--                                               never silently erase the debt
--                                               (the CreditLedgerEntry rule).
-- ════════════════════════════════════════════════════════════════════════
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorProfile_userId_fkey'
      AND conrelid = to_regclass('public."EditorProfile"')
  ) THEN
    ALTER TABLE "EditorProfile" ADD CONSTRAINT "EditorProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorProfile_grantedByUserId_fkey'
      AND conrelid = to_regclass('public."EditorProfile"')
  ) THEN
    ALTER TABLE "EditorProfile" ADD CONSTRAINT "EditorProfile_grantedByUserId_fkey" FOREIGN KEY ("grantedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_creatorUserId_fkey'
      AND conrelid = to_regclass('public."EditRequest"')
  ) THEN
    ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_editorUserId_fkey'
      AND conrelid = to_regclass('public."EditRequest"')
  ) THEN
    ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_editorUserId_fkey" FOREIGN KEY ("editorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_brandId_fkey'
      AND conrelid = to_regclass('public."EditRequest"')
  ) THEN
    ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_campaignId_fkey'
      AND conrelid = to_regclass('public."EditRequest"')
  ) THEN
    ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequestAsset_editRequestId_fkey'
      AND conrelid = to_regclass('public."EditRequestAsset"')
  ) THEN
    ALTER TABLE "EditRequestAsset" ADD CONSTRAINT "EditRequestAsset_editRequestId_fkey" FOREIGN KEY ("editRequestId") REFERENCES "EditRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEarning_editorUserId_fkey'
      AND conrelid = to_regclass('public."EditorEarning"')
  ) THEN
    ALTER TABLE "EditorEarning" ADD CONSTRAINT "EditorEarning_editorUserId_fkey" FOREIGN KEY ("editorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEarning_editRequestId_fkey'
      AND conrelid = to_regclass('public."EditorEarning"')
  ) THEN
    ALTER TABLE "EditorEarning" ADD CONSTRAINT "EditorEarning_editRequestId_fkey" FOREIGN KEY ("editRequestId") REFERENCES "EditRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════════════════
-- 6) CHECK constraints — Prisma cannot express these and is blind to them (so
--    they cause NO `migrate diff` drift). They enforce at the DATABASE level
--    the invariants lib/editor/requests.ts enforces in code, so they still
--    hold if some future path writes these tables directly.
--    RE-APPEND THESE BY HAND if the baseline is ever regenerated.
-- ════════════════════════════════════════════════════════════════════════
DO $$
BEGIN
  -- (a) THE REFERENCE-VIDEO PRECONDITION (Q12.3), at the database level.
  --     `referenceVideoId` is already NOT NULL; this additionally forbids the
  --     empty/whitespace string, which is how a "required" text field is
  --     actually defeated in practice.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_referenceVideoId_present'
      AND conrelid = to_regclass('public."EditRequest"')
  ) THEN
    ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_referenceVideoId_present"
      CHECK (btrim("referenceVideoId") <> '');
  END IF;

  -- (b) The request lifecycle is CLOSED (Q14). A typo'd status would otherwise
  --     make a request invisible to every sweep and every pool read — stranded
  --     forever with the creator's 4 credits spent.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_status_known'
      AND conrelid = to_regclass('public."EditRequest"')
  ) THEN
    ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_status_known"
      CHECK ("status" IN ('AVAILABLE', 'CLAIMED', 'DELIVERED', 'CANCELLED'));
  END IF;

  -- (c) A CLAIMED request has an editor; an AVAILABLE one does not. This is the
  --     CAS invariant (the claim predicate is `status=AVAILABLE AND
  --     editorUserId IS NULL`) expressed as a constraint, so a half-applied
  --     claim cannot exist even if written outside lib/editor/requests.ts.
  --     DELIVERED keeps its editor; CANCELLED may retain one (a delivery-timeout
  --     cancellation records who abandoned it).
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_claim_coherent'
      AND conrelid = to_regclass('public."EditRequest"')
  ) THEN
    ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_claim_coherent"
      CHECK (
        ("status" = 'AVAILABLE'  AND "editorUserId" IS NULL AND "claimedAt" IS NULL)
        OR ("status" = 'CLAIMED'   AND "editorUserId" IS NOT NULL)
        OR ("status" = 'DELIVERED' AND "editorUserId" IS NOT NULL)
        OR "status" = 'CANCELLED'
      );
  END IF;

  -- (d) Credits charged is never negative, and the reclaim counter never is
  --     either. A negative charge would invert the refund bound.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequest_counters_nonnegative'
      AND conrelid = to_regclass('public."EditRequest"')
  ) THEN
    ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_counters_nonnegative"
      CHECK ("creditsCharged" >= 0 AND "reclaimCount" >= 0);
  END IF;

  -- (e) Ingredient kinds are closed. AUDIO is new to this repo (no existing
  --     MIME allowlist covers sound effects) and Q12 requires it.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequestAsset_kind_known'
      AND conrelid = to_regclass('public."EditRequestAsset"')
  ) THEN
    ALTER TABLE "EditRequestAsset" ADD CONSTRAINT "EditRequestAsset_kind_known"
      CHECK ("kind" IN ('IMAGE', 'VIDEO', 'AUDIO'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditRequestAsset_sizeBytes_positive'
      AND conrelid = to_regclass('public."EditRequestAsset"')
  ) THEN
    ALTER TABLE "EditRequestAsset" ADD CONSTRAINT "EditRequestAsset_sizeBytes_positive"
      CHECK ("sizeBytes" > 0);
  END IF;

  -- (f) ⛔ MONEY IS OFF (Q13). Editor pay is RECORDED ONLY in this unit, and
  --     this constraint is what makes that structural rather than a convention:
  --     the ONLY writable status is 'RECORDED'. A later, separately-reviewed
  --     payout unit must ALTER this constraint deliberately to introduce
  --     'PAYABLE'/'PAID' — which means no accidental code path, and no
  --     misconfigured flag, can mark an editor as paid today.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEarning_status_recorded_only'
      AND conrelid = to_regclass('public."EditorEarning"')
  ) THEN
    ALTER TABLE "EditorEarning" ADD CONSTRAINT "EditorEarning_status_recorded_only"
      CHECK ("status" = 'RECORDED');
  END IF;

  -- (g) An accrual is never negative. Amounts are whole cents.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorEarning_amountCents_nonnegative'
      AND conrelid = to_regclass('public."EditorEarning"')
  ) THEN
    ALTER TABLE "EditorEarning" ADD CONSTRAINT "EditorEarning_amountCents_nonnegative"
      CHECK ("amountCents" >= 0);
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════════════════
-- 7) Row-Level Security. MANDATORY for every post-baseline table — the
--    baseline's catalog-driven RLS scan ran at ITS apply time and cannot
--    cover tables created later, so a new table would otherwise deploy with
--    RLS DISABLED and be exposed through the Supabase anon PostgREST API.
--    See docs/SECURITY.md and prisma/__tests__/rls-new-table-guard.test.ts.
--    Already idempotent: ENABLE on an RLS-enabled table is a no-op, and
--    REVOKE of a privilege that is not held is a no-op.
-- ════════════════════════════════════════════════════════════════════════
-- Named one table per statement (not a loop) so the static guard can SEE each
-- table by name on the same statement as ENABLE ROW LEVEL SECURITY.
ALTER TABLE "public"."EditorProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."EditRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."EditRequestAsset" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."EditorEarning" ENABLE ROW LEVEL SECURITY;

-- The REVOKEs must be role-guarded: `anon`/`authenticated` exist only on
-- Supabase, and the chain must also replay on a plain Postgres (the shadow
-- database, the integration harness, a clean-room rebuild). This is the exact
-- defect that broke empty-replay before the 2026-07-17 baseline — the old
-- `enable_rls_*` migrations REVOKEd from roles that do not exist there.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  t text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH t IN ARRAY ARRAY['EditorProfile', 'EditRequest', 'EditRequestAsset', 'EditorEarning'] LOOP
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', t);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', t);
    END IF;
  END LOOP;
END $$;
