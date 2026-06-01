-- Remove the pre-publish brand-approval system (Discord/Slack bots, the
-- "required feedback" toggle, and on-site brand approval). Approval is gone
-- entirely; no code path produces or advances PENDING_APPROVAL anymore.
--
-- Legacy rows stuck in PENDING_APPROVAL are CANCELLED — NOT moved to SCHEDULED.
-- Reasons:
--   * They were never approved, and the approval gate they were waiting on is
--     gone, so silently auto-publishing them (possibly a backlog of past-due
--     posts) on deploy would be surprising. Cancelling is safe + predictable;
--     a creator can reschedule any they still want.
--   * SCHEDULED would also strand them: rehomed parents have no publishJobId
--     (the worker refuses null-job rows), so they'd appear SCHEDULED but never
--     publish.
-- BOTH the parent ScheduledPost AND its child PostTarget rows must be migrated:
-- the worker claims targets by status, so a target left in PENDING_APPROVAL
-- would silently never publish even if the parent were SCHEDULED.
--
-- PENDING_APPROVAL is intentionally LEFT in the PostStatus enum (dropping a
-- Postgres enum value is unsafe — it requires a full type rebuild). A CHECK
-- constraint instead forbids any NEW row from entering that status now that no
-- code path produces it (defense-in-depth for the rolling-deploy window).
--
-- Roll-forward only: this migration drops columns/tables; rolling the app back
-- to a pre-removal release after it runs would crash on the missing schema.

-- 1. Cancel child targets FIRST, then parents (so neither is left in a status
--    no code path can advance, and the worker can't silently skip a target).
UPDATE "PostTarget" SET "status" = 'CANCELLED' WHERE "status" = 'PENDING_APPROVAL';
UPDATE "ScheduledPost" SET "status" = 'CANCELLED' WHERE "status" = 'PENDING_APPROVAL';

-- 2. Forbid new PENDING_APPROVAL rows now that nothing should ever create them.
ALTER TABLE "ScheduledPost"
  ADD CONSTRAINT "ScheduledPost_no_pending_approval"
  CHECK ("status" <> 'PENDING_APPROVAL'::"PostStatus");
ALTER TABLE "PostTarget"
  ADD CONSTRAINT "PostTarget_no_pending_approval"
  CHECK ("status" <> 'PENDING_APPROVAL'::"PostStatus");

-- 3. Drop the approval-mode columns from Campaign.
ALTER TABLE "Campaign" DROP COLUMN IF EXISTS "requireApproval";
ALTER TABLE "Campaign" DROP COLUMN IF EXISTS "approvalMode";

-- 4. Drop the messaging/approval tables.
DROP TABLE IF EXISTS "ApprovalRecord";
DROP TABLE IF EXISTS "CampaignMessaging";

-- 5. Drop the now-unreferenced enum used only by the dropped tables.
DROP TYPE IF EXISTS "MessagingPlatform";
