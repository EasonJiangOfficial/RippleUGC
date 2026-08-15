-- Ripple V2 — THE V1 → V2 MIGRATION MARKER, and the notice it is owed.
--
-- Before this migration NOTHING in the schema distinguished a migrated legacy
-- user from a native V2 signup, so the V2 change could not be explained to the
-- people it actually happened to: there was no cohort to target a banner or an
-- email at. `createdAt` is not that marker (a V2 signup on cutover day is
-- indistinguishable from a legacy row), and `creatorTrialGrantedAt` is not
-- either (native V2 signups are granted a trial too). Both are guesses. These
-- two columns are the fact.
--
-- ⚠️ PURELY ADDITIVE. Two nullable columns on "User". No column is dropped, no
-- type is changed, no existing row is touched, and there is NO BACKFILL and NO
-- DEFAULT — so this cannot force a table rewrite and cannot invent a cohort
-- membership for a row that was never migrated. Every existing row reads NULL,
-- which is the correct answer for all of them: nothing has been migrated yet.
-- `scripts/migrate-pre-v2-users-to-trial.ts` is what stamps `migratedFromV1At`,
-- in the same UPDATE that grants the trial.
--
-- ⚠️ TIMESTAMPS, NOT BOOLEANS, AND THAT IS THE DESIGN. `IS NOT NULL` on each
-- column is exactly the boolean it replaces, so a boolean would cost the same
-- one column and would throw away WHEN. "When" is what makes support triage
-- ("did this account move before or after the credit change?"), a time-bounded
-- banner, and a backfill audit possible at all. Same column count, strictly
-- more information.
--
-- ⚠️ THE DISMISSAL IS SERVER-SIDE ON PURPOSE. localStorage alone would bring
-- the notice back on every other device the creator signs in from, and a banner
-- that returns every session is worse than no banner. This follows the
-- `joinDiscordDismissed` precedent already on "User": one write-once column per
-- dismissible surface, set through PATCH /api/user/profile for the session user.
--
-- ⚠️ IDEMPOTENT, same convention as the rest of this tree: both ADDs are
-- guarded, so a re-apply to a scratch/dev database that already has these
-- columns is a no-op rather than a P3018. Replays cleanly from an empty
-- database.
--
-- NO RLS BLOCK HERE, DELIBERATELY: this migration creates no TABLE. "User"
-- already had row level security enabled by 20260717000000_baseline, and adding
-- a column to a table inherits that table's existing RLS state. The
-- catalog-driven enablement only has to be repeated for tables created AFTER
-- the baseline ran.
--
-- Not applied to any database by this change. Never production.

-- ─── (1) THE COHORT MARKER ──────────────────────────────────────────────────
-- WHEN this account was moved from pre-V2 Ripple to V2. NULL = never migrated.
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "migratedFromV1At" TIMESTAMP(3);

-- ─── (2) THE DISMISSAL ──────────────────────────────────────────────────────
-- WHEN the migrated user dismissed the V1 → V2 explanation notice.
-- NULL = still owed the notice.
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "v1NoticeDismissedAt" TIMESTAMP(3);

-- NO INDEX, deliberately. The only read is "is THIS session's user owed the
-- notice?", which is already a primary-key lookup on the row the request has in
-- hand. The one cohort-wide scan is the one-shot email script, which runs once,
-- offline, over a table this size in well under a second. An index here would
-- be paid for on every "User" write forever to speed up a query that runs once.
