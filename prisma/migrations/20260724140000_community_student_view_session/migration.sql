-- "Student view" preview-session audit.
--
-- Purely ADDITIVE: one new table, no changes to any existing table, no data
-- backfill. A community owner/staffer opens a read-only, self-scoped preview of
-- the MEMBER surface of their OWN community; this row is the audit trail and the
-- server-side revocation handle (`endedAt`). See lib/community/student-view.ts.
--
-- NOT SEEDED. Rows are created only by POST /api/community/[communityId]/student-view.

-- CreateTable
CREATE TABLE "CommunityStudentViewSession" (
    "id" TEXT NOT NULL,
    "communityId" TEXT NOT NULL,
    "viewerUserId" TEXT NOT NULL,
    "relation" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "CommunityStudentViewSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CommunityStudentViewSession_communityId_idx" ON "CommunityStudentViewSession"("communityId");

-- CreateIndex
CREATE INDEX "CommunityStudentViewSession_viewerUserId_idx" ON "CommunityStudentViewSession"("viewerUserId");

-- CreateIndex
CREATE INDEX "CommunityStudentViewSession_viewerUserId_endedAt_idx" ON "CommunityStudentViewSession"("viewerUserId", "endedAt");

-- AddForeignKey
ALTER TABLE "CommunityStudentViewSession" ADD CONSTRAINT "CommunityStudentViewSession_communityId_fkey" FOREIGN KEY ("communityId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityStudentViewSession" ADD CONSTRAINT "CommunityStudentViewSession_viewerUserId_fkey" FOREIGN KEY ("viewerUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row Level Security — MANDATORY for every table created after the
-- 20260717000000 baseline (docs/SECURITY.md §"New tables MUST get RLS";
-- enforced by prisma/__tests__/rls-new-table-guard.test.ts). The baseline's
-- catalog-driven scan ran at ITS apply time and cannot cover a table created
-- later, so without this the table would deploy RLS-DISABLED and be readable —
-- and writable — through the Supabase anon PostgREST API. For THIS table that is
-- an authorization bypass, not just a leak: a row here is the server-side half
-- of a capability that unlocks a community's member surface, so an
-- unauthenticated writer could forge or un-end a preview session, and an
-- unauthenticated reader could enumerate which users own or staff which
-- communities.
--
-- No policies are created, which is deliberate: RLS with zero policies denies
-- everything to non-superuser/non-owner roles. The app connects as the table
-- owner and bypasses RLS, which is exactly the access this needs.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'CommunityStudentViewSession');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'CommunityStudentViewSession'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'CommunityStudentViewSession'); END IF;
END $$;
