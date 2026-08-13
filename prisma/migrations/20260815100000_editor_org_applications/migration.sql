-- Ripple V2 — EDITOR-INITIATED "APPLY TO JOIN AN ORG" (mirror of the
-- org-initiated TeamInvite shareable link).
--
-- ⚠️ IDEMPOTENT throughout, same convention as
-- 20260814120000_editor_self_signup_and_batch_operation in this tree: every
-- CREATE is guarded so a re-apply to a scratch/dev database that already has
-- these objects is a no-op, not a P3018.
--
-- Applied to the LOCAL clone (ripple_dev @ localhost:5434) only. Never
-- production.

-- ─── (1) THE OPT-IN VISIBILITY FLAG ─────────────────────────────────────────
-- Opt-IN, default false — the opposite convention of `marketplaceHidden`
-- (opt-OUT, default false = listed). An org must deliberately turn this on
-- before it appears in the editor-facing browse list; nothing here changes
-- who an org already has invited or seated.
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "openToEditorApplications" BOOLEAN NOT NULL DEFAULT false;

-- ─── (2) THE ENUM ────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EditorOrgApplicationStatus') THEN
    CREATE TYPE "EditorOrgApplicationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED');
  END IF;
END $$;

-- ─── (3) THE APPLICATION TABLE ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "EditorOrgApplication" (
  "id"              TEXT NOT NULL,
  "orgId"           TEXT NOT NULL,
  "editorUserId"    TEXT NOT NULL,
  "status"          "EditorOrgApplicationStatus" NOT NULL DEFAULT 'PENDING',
  "message"         VARCHAR(500),
  "decidedAt"       TIMESTAMP(3),
  "decidedByUserId" TEXT,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL,

  CONSTRAINT "EditorOrgApplication_pkey" PRIMARY KEY ("id")
);

-- One application per (org, editor) ever — the double-submit guard, same
-- shape as CommunityOpportunityApplication's (opportunityId, applicantId).
CREATE UNIQUE INDEX IF NOT EXISTS "EditorOrgApplication_orgId_editorUserId_key"
  ON "EditorOrgApplication" ("orgId", "editorUserId");

CREATE INDEX IF NOT EXISTS "EditorOrgApplication_orgId_status_createdAt_id_idx"
  ON "EditorOrgApplication" ("orgId", "status", "createdAt" DESC, "id" DESC);

CREATE INDEX IF NOT EXISTS "EditorOrgApplication_editorUserId_idx"
  ON "EditorOrgApplication" ("editorUserId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorOrgApplication_orgId_fkey'
      AND conrelid = to_regclass('public."EditorOrgApplication"')
  ) THEN
    ALTER TABLE "EditorOrgApplication"
      ADD CONSTRAINT "EditorOrgApplication_orgId_fkey"
      FOREIGN KEY ("orgId") REFERENCES "User"("id")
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
END
$$;

-- ═══ ROW LEVEL SECURITY FOR THE NEW TABLE (REQUIRED — docs/SECURITY.md) ════
-- Same pattern as BatchOperation in 20260814120000: RLS ON, no POLICY — the
-- table is reachable only through the app's own Prisma connection (owner /
-- bypassrls role), never via the Supabase anon/authenticated PostgREST API.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  t text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH t IN ARRAY ARRAY['EditorOrgApplication'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', t);
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', t);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', t);
    END IF;
  END LOOP;
END $$;
