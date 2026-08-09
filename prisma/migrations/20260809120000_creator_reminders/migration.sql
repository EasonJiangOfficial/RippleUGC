-- Per-creator manager REMINDERS (owner, 2026-08-09: "for students in a brand or
-- community allow me to set reminders that will notify me on my dashboard to do
-- a certain thing with a student on a specific date").
--
-- Purely ADDITIVE: one new table, no column changes, no backfill. Every
-- existing org starts with zero reminders, i.e. exactly today's behaviour.
--
-- KEYED ON BrandMembership (not a denormalised (brandId, creatorId) pair like
-- ProgressLogEntry). BrandMembership is already UNIQUE(brandId, creatorId), so
-- this is the SAME grain, but the real FK gives us ON DELETE CASCADE: when a
-- creator is removed from a roster, lib/remove-creator.ts DELETEs the
-- BrandMembership row and the database takes their reminders with it. Nothing
-- dangles, and no application code has to remember to clean up.
--
-- "dueOn" is TEXT holding a wall-clock "YYYY-MM-DD" calendar date, NOT a
-- timestamp. A reminder set for the 14th must become due at 00:00 on the 14th
-- in the MANAGER's timezone; storing an instant would fire it early or late for
-- every reader outside the writer's zone. ISO-8601 date strings compare
-- lexicographically exactly as they compare chronologically, so the "is it due"
-- predicate is a plain `"dueOn" <= $today` against the viewer's own local date.
-- Same reasoning as BrandMembership."meetingTime" (also a wall-clock string).
--
-- "createdByUserId" is REQUIRED and ON DELETE CASCADE. It is not attribution
-- metadata: it is the AUDIENCE. A reminder is shown only to the manager who
-- wrote it (owner, 2026-08-09: "remind whoever set the reminder to check in on
-- them"), so a NULL would make the row invisible to everyone, and a deleted User
-- must not leave a reminder aimed at an account that can no longer sign in.
-- Losing the org SEAT rather than the account is handled in application code
-- (lib/team/manage.ts), because a BrandTeamMember row is not an FK parent here.
--
-- WRITTEN, NOT APPLIED (no database is reachable from this worktree).

-- CreateTable
CREATE TABLE "CreatorReminder" (
    "id" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "dueOn" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "doneAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreatorReminder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
-- The DASHBOARD read leads on the owning manager: "my live reminders due on or
-- before today" (createdByUserId = $me AND doneAt IS NULL AND dueOn <= $today).
CREATE INDEX "CreatorReminder_createdByUserId_doneAt_dueOn_idx" ON "CreatorReminder"("createdByUserId", "doneAt", "dueOn");

-- CreateIndex
-- The per-creator CARD read leads on the membership, still filtered to the
-- viewing manager's own rows.
CREATE INDEX "CreatorReminder_membershipId_createdByUserId_idx" ON "CreatorReminder"("membershipId", "createdByUserId");

-- AddForeignKey
ALTER TABLE "CreatorReminder" ADD CONSTRAINT "CreatorReminder_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "BrandMembership"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorReminder" ADD CONSTRAINT "CreatorReminder_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Row Level Security for the new CreatorReminder table (REQUIRED) ───────
-- The catalog-wide RLS enablement in 20260717000000_baseline ran its
-- `pg_tables WHERE rowsecurity = false` scan at ITS apply time — BEFORE this
-- migration creates CreatorReminder — and Prisma runs each migration exactly
-- once. Without this block the table would deploy with RLS DISABLED and be
-- exposed via the Supabase anon PostgREST API (docs/SECURITY.md mandates RLS on
-- every new table), which for THIS table would mean publishing managers'
-- private notes about named students. Copies the baseline's role-existence-
-- guarded idiom VERBATIM (see 20260723040000_progress_log_entries): ENABLE ROW
-- LEVEL SECURITY always runs, while the belt-and-suspenders REVOKEs are guarded
-- on `anon`/`authenticated` existence so a plain Postgres (docker/CI, a fresh
-- non-Supabase DB) where those roles are absent still replays cleanly via
-- `migrate deploy`.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'CreatorReminder');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'CreatorReminder');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'CreatorReminder');
  END IF;
END $$;
