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

-- ─── (3) THE APPLICATION TABLE — DELIBERATELY NOT CREATED HERE ──────────────
--
-- ⛔ THIS FILE USED TO CREATE "EditorOrgApplication" WITH A DIFFERENT SHAPE THAN
-- THE ONE prisma/schema.prisma DESCRIBES, AND THAT COULD NEVER CONVERGE.
--
-- The 2026-08-26 catch-up merge brought both authorings of this feature into one
-- chain. This V2 file created ("orgId", "message" VARCHAR(500), "status" of enum
-- type "EditorOrgApplicationStatus"); the later main-side
-- 20260820180000_editor_workflow_and_identity creates ("brandId", "note"
-- VARCHAR(1000), "status" TEXT). schema.prisma keeps ONLY the main-side shape —
-- unlike "EditorProfile", where the model deliberately keeps BOTH column sets.
--
-- These are not additive variants of each other, they are two names for the same
-- column, so no union exists:
--   * on an EMPTY database this file sorts FIRST, so `CREATE TABLE IF NOT EXISTS`
--     in 20260820180000 would no-op against THIS table and its
--     `CREATE INDEX ... ("status", ...)` failed with 42703 — the reproduced
--     defect this edit closes;
--   * on PRODUCTION the reverse is true. 20260820180000 is already applied and
--     this file is still PENDING, so the CREATE TABLE below would have no-opped
--     and `CREATE UNIQUE INDEX ... ("orgId", "editorUserId")` would have failed
--     with 42703 the next time a deploy ran. This file was broken in BOTH
--     directions, not one.
--
-- So the main-side file is the SOLE creator of this table, and this section is
-- reduced to nothing. Nothing is dropped: on production this block never ran, and
-- on a fresh database the table simply arrives 5 migrations later. No migration
-- between here and 20260820180000 reads or writes "EditorOrgApplication"
-- (20260816090000 only mentions it in a comment), so the gap is unobservable.
--
-- The enum in section (2) above IS still created — prisma/schema.prisma still
-- declares `enum EditorOrgApplicationStatus`, so the type must exist even though
-- no column is typed with it.
--
-- RLS: there is no new table here any more, so there is nothing to enable it on.
-- 20260820180000 enables RLS on "EditorOrgApplication" in the same migration that
-- creates it, which is what docs/SECURITY.md requires.
