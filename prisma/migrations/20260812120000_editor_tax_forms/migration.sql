-- Ripple V2 — THE EDITOR'S SIGNED TAX CERTIFICATE, COLLECTED BEFORE THE FIRST
-- PAYMENT.
--
-- ⚠️ HAND-WRITTEN AND NOT APPLIED ANYWHERE. There is no database in this
-- worktree; this file was never run against Postgres. It uses IF NOT EXISTS
-- throughout and adds two brand-new tables plus two columns.
--
-- ═══ WHAT THE OWNER ASKED FOR ══════════════════════════════════════════════
-- 2026-08-09, verbatim: "can I just send them a form through ripple and they
-- have to fill it out and reupload it into ripple and we're good". His editors
-- are in the PHILIPPINES, so the usual certificate is a Form W-8BEN — which is
-- NOT filed with the IRS; the PAYER keeps it on file. A US person files a W-9.
--
-- ⛔ RIPPLE TAKES NO TAX POSITION HERE. No withholding, no year-to-date
-- accumulator, no 1099. The single question asked is a SELF-DECLARATION by the
-- editor ("are you a US person?"), which is exactly what the real forms are.
-- The PayPal-vs-1099 question is the owner's accountant's, and it is flagged in
-- the unit report rather than answered in a schema.
--
-- ⛔ NOTHING BELOW MOVES MONEY. No provider is contacted anywhere in this lane;
-- `EDITOR_PAYOUT_ENABLED` and lib/editor/payout.ts are untouched and still have
-- exactly one (admin) caller. `EditorEarning` is not touched by this migration.
--
-- ═══ WHY THE FORM IS COLLECTED *BEFORE* THE PAYMENT ════════════════════════
-- That is the entire protective value: the certificate documents that the
-- payment was correctly treated AT THE TIME IT WAS MADE. Collected afterwards
-- it documents nothing about the payments that already happened. So
-- `EditorWithdrawalRequest.taxFormId` below is NOT NULL — the DATABASE, not a
-- handler, refuses a payout request from an editor with no form on file, in the
-- same spirit as `EditorWithdrawalRequest_meets_minimum` enforces the owner's
-- 10-credit floor.

-- ─── (1) THE ONE TAX QUESTION, on the payout account. ───────────────────────
-- Nullable, and NULL is a real third state: NOT ASKED YET. A defaulted `false`
-- would make the payer's file say "we assumed they were foreign", which is the
-- assumption the signed form exists to replace. A withdrawal is refused while
-- it is NULL.
ALTER TABLE "EditorPayoutAccount"
  ADD COLUMN IF NOT EXISTS "usPerson" BOOLEAN;

-- ─── (2) The signed certificate. ────────────────────────────────────────────
-- ⚠️ THE MOST SENSITIVE TABLE IN THE PRODUCT. A signed W-8BEN carries full
-- legal name, residential address, date of birth and often a foreign TIN.
-- `formStoragePath` is the S3 key and is treated as a SECRET: it is never
-- selected into a browser-facing response (it is in
-- EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS and in .semgrep's
-- credential-field-select), it contains no user id / email / filename, and the
-- only retrieval is a short-lived signed GET minted server-side for an ADMIN,
-- which writes an EditorTaxFormAccess row naming who did it.
CREATE TABLE IF NOT EXISTS "EditorTaxForm" (
  "id"              TEXT NOT NULL,
  "userId"          TEXT NOT NULL,
  "formType"        TEXT NOT NULL,
  "status"          TEXT NOT NULL DEFAULT 'PENDING',
  "formStoragePath" TEXT NOT NULL,
  "contentType"     TEXT NOT NULL,
  "sizeBytes"       INTEGER NOT NULL,
  "uploadedAt"      TIMESTAMP(3),
  "supersededAt"    TIMESTAMP(3),
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EditorTaxForm_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "EditorTaxForm_userId_status_idx"
  ON "EditorTaxForm" ("userId", "status");

-- ONE CURRENT CERTIFICATE PER EDITOR, ENFORCED HERE AND NOT IN A HANDLER.
-- Confirming two uploads concurrently lands in two threads that both retire the
-- old form and both try to file their own; only this index makes the second one
-- fail. Two FILED rows would mean "which form was on file?" has two answers,
-- which is the one question this table exists to answer.
--
-- PARTIAL (status = 'FILED') so SUPERSEDED history accumulates freely — an
-- editor may re-file many times over their life, and every superseded row is
-- kept forever because payments were authorised against it. Prisma cannot
-- express a partial unique index, so this is raw SQL exactly as
-- EditorWithdrawalRequest_one_open_per_editor_idx already is.
CREATE UNIQUE INDEX IF NOT EXISTS "EditorTaxForm_one_filed_per_editor_idx"
  ON "EditorTaxForm" ("userId")
  WHERE "status" = 'FILED';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorTaxForm_userId_fkey'
      AND conrelid = to_regclass('public."EditorTaxForm"')
  ) THEN
    ALTER TABLE "EditorTaxForm"
      ADD CONSTRAINT "EditorTaxForm_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  -- Bounded vocabulary. W8BEN = a foreign individual, W8BENE = a foreign
  -- entity, W9 = a US person. Nothing else is a certificate this product knows
  -- how to serve, and an unreviewed fourth value must not be writable even by
  -- raw SQL.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorTaxForm_formType_allowed'
      AND conrelid = to_regclass('public."EditorTaxForm"')
  ) THEN
    ALTER TABLE "EditorTaxForm"
      ADD CONSTRAINT "EditorTaxForm_formType_allowed"
      CHECK ("formType" IN ('W8BEN', 'W8BENE', 'W9'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorTaxForm_status_allowed'
      AND conrelid = to_regclass('public."EditorTaxForm"')
  ) THEN
    ALTER TABLE "EditorTaxForm"
      ADD CONSTRAINT "EditorTaxForm_status_allowed"
      CHECK ("status" IN ('PENDING', 'FILED', 'SUPERSEDED'));
  END IF;

  -- A FILED row is the one that unblocks a payout, so it must actually carry a
  -- confirmed upload. A PENDING row must NOT — it is a minted key with no bytes
  -- behind it yet, and a PENDING row with an uploadedAt would read as filed to
  -- anyone glancing at the table.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorTaxForm_filed_requires_upload'
      AND conrelid = to_regclass('public."EditorTaxForm"')
  ) THEN
    ALTER TABLE "EditorTaxForm"
      ADD CONSTRAINT "EditorTaxForm_filed_requires_upload"
      CHECK (
        ("status" = 'PENDING'    AND "uploadedAt" IS NULL     AND "supersededAt" IS NULL)
        OR
        ("status" = 'FILED'      AND "uploadedAt" IS NOT NULL AND "supersededAt" IS NULL)
        OR
        ("status" = 'SUPERSEDED' AND "supersededAt" IS NOT NULL)
      );
  END IF;

  -- A blank key would sign a URL for the bucket root; a non-positive size would
  -- mean "we recorded a certificate with no bytes in it".
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorTaxForm_object_present'
      AND conrelid = to_regclass('public."EditorTaxForm"')
  ) THEN
    ALTER TABLE "EditorTaxForm"
      ADD CONSTRAINT "EditorTaxForm_object_present"
      CHECK (btrim("formStoragePath") <> '' AND "sizeBytes" > 0);
  END IF;

  -- The key must stay inside the tax-form namespace. Mirrors
  -- `isOwnedEditorTaxFormPath` in lib/editor/tax-form-catalog.ts: a key outside
  -- this prefix would mean an admin could be handed a signed download of an
  -- arbitrary object in the bucket.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorTaxForm_path_in_namespace'
      AND conrelid = to_regclass('public."EditorTaxForm"')
  ) THEN
    ALTER TABLE "EditorTaxForm"
      ADD CONSTRAINT "EditorTaxForm_path_in_namespace"
      CHECK ("formStoragePath" LIKE 'editor-tax-forms/%');
  END IF;
END
$$;

-- ─── (3) WHO LOOKED AT WHOSE TAX DOCUMENT. Append-only. ─────────────────────
-- ⚠️ `viewedByUserId` HAS NO FOREIGN KEY AND `viewedByEmail` IS A SNAPSHOT, ON
-- PURPOSE. An access log whose subject can be erased by deleting a user row is
-- not an access log — ON DELETE SET NULL (right for
-- EditorWithdrawalRequest.settledBy, where the record is about the MONEY) would
-- turn "the owner opened Juan's W-8BEN" into "somebody did".
CREATE TABLE IF NOT EXISTS "EditorTaxFormAccess" (
  "id"             TEXT NOT NULL,
  "taxFormId"      TEXT NOT NULL,
  "editorUserId"   TEXT NOT NULL,
  "viewedByUserId" TEXT NOT NULL,
  "viewedByEmail"  TEXT NOT NULL,
  "viewedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EditorTaxFormAccess_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "EditorTaxFormAccess_editorUserId_viewedAt_idx"
  ON "EditorTaxFormAccess" ("editorUserId", "viewedAt");
CREATE INDEX IF NOT EXISTS "EditorTaxFormAccess_taxFormId_viewedAt_idx"
  ON "EditorTaxFormAccess" ("taxFormId", "viewedAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorTaxFormAccess_taxFormId_fkey'
      AND conrelid = to_regclass('public."EditorTaxFormAccess"')
  ) THEN
    ALTER TABLE "EditorTaxFormAccess"
      ADD CONSTRAINT "EditorTaxFormAccess_taxFormId_fkey"
      FOREIGN KEY ("taxFormId") REFERENCES "EditorTaxForm"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

-- ─── (4) THE GATE, AT THE DATABASE. ─────────────────────────────────────────
-- Every withdrawal request names the EXACT certificate that was on file when it
-- was raised. NOT NULL, so a request for an editor with no form CANNOT EXIST —
-- the same discipline as the 10-credit CHECK: a floor that only lives in a
-- handler is a floor a script walks past.
--
-- ⚠️ WHY `SET NOT NULL` IS SAFE HERE, STATED SO IT IS CHECKABLE:
-- "EditorWithdrawalRequest" is CREATEd by the immediately-preceding migration
-- (20260811120000_editor_payout_destination_and_withdrawal_requests), which is
-- ALSO unapplied — both ship in the same deploy, so the table is EMPTY when
-- this runs. The guard below turns the pathological case (a database where the
-- previous migration already ran and rows exist) into a SELF-DESCRIBING deploy
-- failure rather than a bare constraint-violation stack trace. Failing the
-- deploy is the right outcome there: a withdrawal request already queued with
-- no tax form behind it is exactly the situation a human has to look at, and
-- back-filling a fake certificate id would defeat the whole feature.
--
-- ⚠️ WHAT THE FK DOES AND DOES NOT PROVE: it proves a form ROW exists. The
-- "and it is FILED, not PENDING" half is a cross-table predicate no CHECK can
-- express; that is enforced by `requestEditorWithdrawal` (the one writer) plus
-- EditorTaxForm_one_filed_per_editor_idx. Said out loud so nobody reads the FK
-- as a stronger guarantee than it is.
ALTER TABLE "EditorWithdrawalRequest"
  ADD COLUMN IF NOT EXISTS "taxFormId" TEXT;

DO $$
DECLARE
  orphan_count bigint;
BEGIN
  SELECT count(*) INTO orphan_count
  FROM "EditorWithdrawalRequest"
  WHERE "taxFormId" IS NULL;

  IF orphan_count > 0 THEN
    RAISE EXCEPTION
      'Cannot make EditorWithdrawalRequest.taxFormId NOT NULL: % existing row(s) have no tax certificate. '
      'Every payout request must name the W-8BEN/W-9 that was on file when it was raised. '
      'Resolve those rows by hand (settle, cancel, or attach the certificate the editor filed) and re-run.',
      orphan_count;
  END IF;

  ALTER TABLE "EditorWithdrawalRequest" ALTER COLUMN "taxFormId" SET NOT NULL;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorWithdrawalRequest_taxFormId_fkey'
      AND conrelid = to_regclass('public."EditorWithdrawalRequest"')
  ) THEN
    -- RESTRICT, not CASCADE and not SET NULL: deleting the certificate a
    -- payment was made under would erase the evidence for that payment, which
    -- is the one thing this lane exists to preserve.
    ALTER TABLE "EditorWithdrawalRequest"
      ADD CONSTRAINT "EditorWithdrawalRequest_taxFormId_fkey"
      FOREIGN KEY ("taxFormId") REFERENCES "EditorTaxForm"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS "EditorWithdrawalRequest_taxFormId_idx"
  ON "EditorWithdrawalRequest" ("taxFormId");

-- ═══ ROW LEVEL SECURITY FOR BOTH NEW TABLES (REQUIRED — docs/SECURITY.md) ══
-- The catalog-wide RLS enablement in 20260717000000_baseline ran its
-- `pg_tables WHERE rowsecurity = false` scan at ITS apply time — BEFORE this
-- migration creates these tables — and Prisma runs each migration exactly once.
-- Without this block they would deploy with RLS DISABLED and be exposed via the
-- Supabase anon PostgREST API.
--
-- ⚠️ THIS IS THE WORST TABLE IN THE PRODUCT TO GET THIS WRONG ON. An anon read
-- of "EditorTaxForm" hands out every editor's tax-document KEY, and the bucket
-- those keys point at still answers anonymous GETs (lib/storage-url.ts:
-- unconditional public-read grant, lockdown planned not done). That is one
-- query away from every editor's full legal name, home address, date of birth
-- and foreign TIN. An anon WRITE would be worse still: forging a FILED row
-- would let a payout past the gate this whole migration exists to install.
--
-- Copies the baseline's role-existence-guarded idiom VERBATIM (see
-- 20260811120000_editor_payout_destination_and_withdrawal_requests): ENABLE ROW
-- LEVEL SECURITY always runs, while the belt-and-suspenders REVOKEs are guarded
-- on `anon`/`authenticated` existence so a plain Postgres (docker/CI, a fresh
-- non-Supabase DB) where those roles are absent still replays cleanly via
-- `migrate deploy`.
--
-- No POLICY is created, deliberately: with RLS enabled and no policy, the table
-- is readable ONLY by the owner/bypassrls role the app connects as. Every
-- legitimate access goes through the Next Prisma client, which does exactly
-- that. A policy would be a second, weaker door.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  t text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH t IN ARRAY ARRAY['EditorTaxForm', 'EditorTaxFormAccess'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', t);
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', t);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', t);
    END IF;
  END LOOP;
END $$;
