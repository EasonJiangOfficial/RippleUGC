-- Restore the pre-publish brand-approval system ("Auto Feedback").
--
-- This is the INVERSE of 20260531000000_remove_approval_system, PLUS the new
-- per-creator channel table (CreatorApprovalChannel — R1). It is additive and
-- safe on existing data:
--   * The two Campaign columns re-default to NONE / false, so every existing
--     campaign keeps today's behaviour (no approval) until a brand opts in.
--   * The CHECK constraints that the removal migration added (which FORBID any
--     row from entering PENDING_APPROVAL) are DROPPED — without this, the whole
--     feature is dead on arrival: every PENDING_APPROVAL insert/update would
--     throw. This is the single most important step of the restore.
--   * PostStatus.PENDING_APPROVAL was intentionally LEFT in the enum by the
--     removal migration (dropping a Postgres enum value is unsafe), so it is
--     NOT re-created here — only the constraints that gated it are removed.

-- 1. Drop the "no PENDING_APPROVAL" CHECK constraints so the status is usable
--    again on both the parent post and its child targets.
ALTER TABLE "ScheduledPost" DROP CONSTRAINT IF EXISTS "ScheduledPost_no_pending_approval";
ALTER TABLE "PostTarget"   DROP CONSTRAINT IF EXISTS "PostTarget_no_pending_approval";

-- 2. Re-create the enum used by the messaging/approval tables.
DO $$ BEGIN
  CREATE TYPE "MessagingPlatform" AS ENUM ('DISCORD', 'SLACK');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 3. Re-add the approval columns to Campaign (defaults keep existing rows at
--    NONE / false — no behaviour change until a brand opts in).
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "requireApproval" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "approvalMode"    TEXT    NOT NULL DEFAULT 'NONE';

-- 4. Re-create CampaignMessaging (workspace/guild + bot token — R4).
CREATE TABLE IF NOT EXISTS "CampaignMessaging" (
  "id"                    TEXT NOT NULL,
  "campaignId"            TEXT NOT NULL,
  "platform"              "MessagingPlatform" NOT NULL,
  "guildId"               TEXT,
  "guildName"             TEXT,
  "channelId"             TEXT,
  "channelName"           TEXT,
  "botAccessToken"        TEXT,
  "slackTeamId"           TEXT,
  "slackTeamName"         TEXT,
  "slackChannelId"        TEXT,
  "slackChannelName"      TEXT,
  "slackBotToken"         TEXT,
  "approvalRequired"      BOOLEAN NOT NULL DEFAULT false,
  "approvalTimeoutAction" TEXT NOT NULL DEFAULT 'AUTO_APPROVE',
  "mentionUserIds"        TEXT[],
  "mentionRoleIds"        TEXT[],
  "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"             TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CampaignMessaging_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "CampaignMessaging"
  DROP CONSTRAINT IF EXISTS "CampaignMessaging_campaignId_fkey";
ALTER TABLE "CampaignMessaging"
  ADD CONSTRAINT "CampaignMessaging_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS "CampaignMessaging_campaignId_platform_key"
  ON "CampaignMessaging"("campaignId", "platform");

-- 5. NEW (R1): per-creator channel mapping table.
CREATE TABLE IF NOT EXISTS "CreatorApprovalChannel" (
  "id"                  TEXT NOT NULL,
  "campaignMessagingId" TEXT NOT NULL,
  "creatorUserId"       TEXT NOT NULL,
  "channelId"           TEXT NOT NULL,
  "channelName"         TEXT,
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CreatorApprovalChannel_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "CreatorApprovalChannel"
  DROP CONSTRAINT IF EXISTS "CreatorApprovalChannel_campaignMessagingId_fkey";
ALTER TABLE "CreatorApprovalChannel"
  ADD CONSTRAINT "CreatorApprovalChannel_campaignMessagingId_fkey"
  FOREIGN KEY ("campaignMessagingId") REFERENCES "CampaignMessaging"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CreatorApprovalChannel"
  DROP CONSTRAINT IF EXISTS "CreatorApprovalChannel_creatorUserId_fkey";
ALTER TABLE "CreatorApprovalChannel"
  ADD CONSTRAINT "CreatorApprovalChannel_creatorUserId_fkey"
  FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS "CreatorApprovalChannel_campaignMessagingId_creatorUserId_key"
  ON "CreatorApprovalChannel"("campaignMessagingId", "creatorUserId");
CREATE INDEX IF NOT EXISTS "CreatorApprovalChannel_creatorUserId_idx"
  ON "CreatorApprovalChannel"("creatorUserId");

-- 6. Re-create ApprovalRecord (per-platform message tracking).
CREATE TABLE IF NOT EXISTS "ApprovalRecord" (
  "id"              TEXT NOT NULL,
  "scheduledPostId" TEXT NOT NULL,
  "platform"        "MessagingPlatform" NOT NULL,
  "messageId"       TEXT NOT NULL,
  "channelId"       TEXT NOT NULL,
  "status"          TEXT NOT NULL DEFAULT 'PENDING',
  "decidedBy"       TEXT,
  "decidedByName"   TEXT,
  "decidedAt"       TIMESTAMP(3),
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApprovalRecord_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "ApprovalRecord"
  DROP CONSTRAINT IF EXISTS "ApprovalRecord_scheduledPostId_fkey";
ALTER TABLE "ApprovalRecord"
  ADD CONSTRAINT "ApprovalRecord_scheduledPostId_fkey"
  FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "ApprovalRecord_scheduledPostId_idx"
  ON "ApprovalRecord"("scheduledPostId");
