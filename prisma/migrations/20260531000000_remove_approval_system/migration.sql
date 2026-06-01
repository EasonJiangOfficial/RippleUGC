-- Remove the pre-publish brand-approval system (Discord/Slack bots, the
-- "required feedback" toggle, and on-site brand approval). Approval is gone
-- entirely; any post that previously sat in PENDING_APPROVAL is moved to its
-- normal SCHEDULED state so nothing is orphaned in a status that no code path
-- can ever advance again.
--
-- NOTE 1: the PENDING_APPROVAL value is intentionally LEFT in the PostStatus
-- enum — dropping a Postgres enum value is unsafe (it requires a full type
-- rebuild and breaks any row/default still referencing it). The value simply
-- becomes unused.
--
-- NOTE 2: the task brief suggested moving these rows to 'DRAFT', but DRAFT is
-- NOT a member of the PostStatus enum (it has no DRAFT value), so that UPDATE
-- would fail. The product intent is "posts that previously required approval
-- now just go straight to their normal SCHEDULED state", so we use 'SCHEDULED'.

-- 1. Re-home any post still pending approval BEFORE dropping anything, so no
--    row is left in a dead status.
UPDATE "ScheduledPost" SET "status" = 'SCHEDULED' WHERE "status" = 'PENDING_APPROVAL';

-- 2. Drop the approval-mode columns from Campaign.
ALTER TABLE "Campaign" DROP COLUMN IF EXISTS "requireApproval";
ALTER TABLE "Campaign" DROP COLUMN IF EXISTS "approvalMode";

-- 3. Drop the messaging/approval tables.
DROP TABLE IF EXISTS "ApprovalRecord";
DROP TABLE IF EXISTS "CampaignMessaging";

-- 4. Drop the now-unreferenced enum used only by the dropped tables.
DROP TYPE IF EXISTS "MessagingPlatform";
