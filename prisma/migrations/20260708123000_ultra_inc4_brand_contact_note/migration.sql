-- ULTRA managed tier — Increment 4: VA brand-approval queue
-- (.claude/plan/ultra-workflow-v2.md §3, ultra-build-log.md Inc 4).
--
-- ADDITIVE ONLY: one nullable TEXT column on the existing, already-RLS-covered
-- Campaign table — the per-campaign "who to send the cut to" note surfaced
-- read-only on the VA brand-approval card. No new table → no new RLS policy.
-- No DROP / RENAME / NOT-NULL-without-default. Safe to `migrate deploy` on prod.

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "brandContactNote" TEXT;
