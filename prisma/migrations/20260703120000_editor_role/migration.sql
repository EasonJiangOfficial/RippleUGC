-- Editor team-staff role + editor→student assignment (editor dashboard).
--
-- An EDITOR is NOT a new global account role — it is a BrandTeamMember whose
-- `role` string is "EDITOR" (the column is a free String defaulting "MANAGER";
-- no enum migration needed). This migration adds ONLY the editor↔student link
-- table, org-scoped by brandId.
--
-- Unlike VaAssignment (one creator → one VA), the relationship is many↔many
-- within an org, so the row is unique on the [editor, student] PAIR.
CREATE TABLE "EditorAssignment" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "editorUserId" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EditorAssignment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EditorAssignment_editorUserId_creatorUserId_key"
  ON "EditorAssignment"("editorUserId", "creatorUserId");
CREATE INDEX "EditorAssignment_brandId_idx" ON "EditorAssignment"("brandId");
CREATE INDEX "EditorAssignment_editorUserId_idx" ON "EditorAssignment"("editorUserId");
CREATE INDEX "EditorAssignment_creatorUserId_idx" ON "EditorAssignment"("creatorUserId");
ALTER TABLE "EditorAssignment" ADD CONSTRAINT "EditorAssignment_brandId_fkey"
  FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EditorAssignment" ADD CONSTRAINT "EditorAssignment_editorUserId_fkey"
  FOREIGN KEY ("editorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EditorAssignment" ADD CONSTRAINT "EditorAssignment_creatorUserId_fkey"
  FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS lockdown: new public tables ship locked (only the BYPASSRLS service /
-- Prisma superuser connection reads them) — matches the 2026-06-30 RLS
-- re-enable sweep (#504) and the ultra_phase0 pattern. RLS-on + zero policies
-- = deny-all for anon + authenticated; the REVOKE is defence-in-depth so the
-- Supabase REST API cannot reach the table.
ALTER TABLE "EditorAssignment" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "EditorAssignment" FROM anon, authenticated;
