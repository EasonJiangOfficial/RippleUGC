-- Architecture audit P0-4 / P1-11: add missing foreign-key indexes and
-- status+time composite indexes. Prisma/Postgres index @id and @unique
-- automatically but NOT plain foreign keys — unindexed FKs make
-- onDelete: Cascade do a sequential scan per parent row, and join filters
-- slow. Composite indexes match the hot worker/cron `where` shapes.
--
-- Metadata-only migration: no data is touched. All statements use
-- IF NOT EXISTS so a partially-applied run is idempotent.

-- ─── Foreign-key indexes (P0-4) ──────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS "Account_userId_idx" ON "Account"("userId");
CREATE INDEX IF NOT EXISTS "Session_userId_idx" ON "Session"("userId");
CREATE INDEX IF NOT EXISTS "Campaign_brandId_idx" ON "Campaign"("brandId");
CREATE INDEX IF NOT EXISTS "ConnectedAccount_campaignId_idx" ON "ConnectedAccount"("campaignId");
CREATE INDEX IF NOT EXISTS "ScheduledPost_videoId_idx" ON "ScheduledPost"("videoId");
CREATE INDEX IF NOT EXISTS "PostTarget_connectedAccountId_idx" ON "PostTarget"("connectedAccountId");
CREATE INDEX IF NOT EXISTS "EngagementSession_connectedAccountId_idx" ON "EngagementSession"("connectedAccountId");
CREATE INDEX IF NOT EXISTS "EngagementSession_scheduledPostId_idx" ON "EngagementSession"("scheduledPostId");
CREATE INDEX IF NOT EXISTS "EngagementAction_sessionId_idx" ON "EngagementAction"("sessionId");
CREATE INDEX IF NOT EXISTS "InspirationSource_publicCreatorId_idx" ON "InspirationSource"("publicCreatorId");
CREATE INDEX IF NOT EXISTS "PayCycleEntry_creatorId_idx" ON "PayCycleEntry"("creatorId");
CREATE INDEX IF NOT EXISTS "Payment_brandId_idx" ON "Payment"("brandId");
CREATE INDEX IF NOT EXISTS "Payment_creatorId_idx" ON "Payment"("creatorId");
CREATE INDEX IF NOT EXISTS "Payment_campaignId_idx" ON "Payment"("campaignId");
CREATE INDEX IF NOT EXISTS "PostComment_authorId_idx" ON "PostComment"("authorId");
CREATE INDEX IF NOT EXISTS "ApprovalRecord_scheduledPostId_idx" ON "ApprovalRecord"("scheduledPostId");
CREATE INDEX IF NOT EXISTS "DriveWatchFolder_userId_idx" ON "DriveWatchFolder"("userId");
CREATE INDEX IF NOT EXISTS "BrandTeamMember_userId_idx" ON "BrandTeamMember"("userId");
CREATE INDEX IF NOT EXISTS "BrandInvite_campaignId_idx" ON "BrandInvite"("campaignId");
CREATE INDEX IF NOT EXISTS "CampaignDocument_uploadedBy_idx" ON "CampaignDocument"("uploadedBy");

-- ─── Status + time composite indexes (P1-11) ─────────────────────────────────
CREATE INDEX IF NOT EXISTS "ScheduledPost_status_scheduledAt_idx" ON "ScheduledPost"("status", "scheduledAt");
CREATE INDEX IF NOT EXISTS "Payment_status_createdAt_idx" ON "Payment"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "PortfolioJob_status_createdAt_idx" ON "PortfolioJob"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "Portfolio_status_trialEndsAt_idx" ON "Portfolio"("status", "trialEndsAt");
CREATE INDEX IF NOT EXISTS "BrandInvite_status_expiresAt_idx" ON "BrandInvite"("status", "expiresAt");

-- ─── MatchExclusion: scope the unique to userId (architecture P1-7) ──────────
-- Exclusions are per-user. (A,B) are stored canonically sorted by
-- lib/matching/match.ts pairKey, so widening the unique with userId only
-- relaxes it — no existing row can conflict.
DROP INDEX IF EXISTS "MatchExclusion_platformPostIdA_platformPostIdB_key";
CREATE UNIQUE INDEX IF NOT EXISTS "MatchExclusion_userId_platformPostIdA_platformPostIdB_key"
  ON "MatchExclusion"("userId", "platformPostIdA", "platformPostIdB");
