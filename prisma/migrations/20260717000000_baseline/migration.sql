-- ════════════════════════════════════════════════════════════════════════════
-- 2026-07-17 BASELINE — squash of the entire pre-2026-07-17 migration chain.
--
-- WHAT THIS IS
--   A single migration that materializes the CURRENT prisma/schema.prisma from an
--   empty database, PLUS every persistent database object the old chain created via
--   raw SQL that Prisma cannot represent in schema.prisma (partial / expression /
--   GIN / ivfflat indexes, CHECK constraints, a trigger + its function, and RLS
--   enablement). It replaces the ~207 historical migration directories that no
--   longer replay cleanly from empty (documented historical defects: RLS REVOKEs
--   reference Supabase-only roles; a data backfill references an enum value added
--   later in the chain). See prisma/migrations/README.md.
--
-- STRUCTURE
--   1. CREATE EXTENSION vector, pg_trgm      — MUST precede the vector(1536)
--      columns and the gin_trgm_ops indexes below (repo convention:
--      20260521_inspiration_trend_corpus, 20260527090000_alert_message_trgm).
--   2. Schema body                            — verbatim output of
--      `prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma
--      --script` (all tables, columns, enums, standard indexes, FKs).
--   3. "Non-schema-representable objects…"    — every CARRY object from the old
--      chain, reproduced with a comment naming its source migration.
--
-- PROD RESOLVE IS MANDATORY BEFORE THIS BRANCH MERGES — the existing prod database
-- already has all of these objects applied. `prisma migrate resolve --applied
-- 20260717000000_baseline` must be run against prod so `migrate deploy` treats this
-- as already-applied instead of trying to re-create existing tables. See the README.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── Extensions (must precede vector(1536) columns + gin_trgm_ops indexes) ───
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('USER', 'ADMIN', 'REVIEWER');

-- CreateEnum
CREATE TYPE "Plan" AS ENUM ('FREE', 'PRO', 'MAX', 'ULTRA', 'ADMIN');

-- CreateEnum
CREATE TYPE "AccountRole" AS ENUM ('CREATOR', 'BRAND', 'VA');

-- CreateEnum
CREATE TYPE "OrgType" AS ENUM ('BRAND', 'COMMUNITY');

-- CreateEnum
CREATE TYPE "Platform" AS ENUM ('INSTAGRAM', 'TIKTOK', 'YOUTUBE', 'FACEBOOK');

-- CreateEnum
CREATE TYPE "PostStatus" AS ENUM ('PENDING_APPROVAL', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'PARTIALLY_PUBLISHED', 'FAILED', 'CANCELLED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ReferenceVideoType" AS ENUM ('TREND_VIDEO', 'PUBLIC_CREATOR_VIDEO');

-- CreateEnum
CREATE TYPE "CreativePhase" AS ENUM ('NOT_STARTED', 'FILMING', 'EDITING', 'FEEDBACK', 'ERROR', 'POSTED');

-- CreateEnum
CREATE TYPE "LogLevel" AS ENUM ('INFO', 'WARN', 'ERROR');

-- CreateEnum
CREATE TYPE "EngagementSessionStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "EngagementActionType" AS ENUM ('LIKE', 'COPY_LINK', 'FOLLOW', 'RESHARE', 'COMMENT', 'SCROLL', 'SAVE');

-- CreateEnum
CREATE TYPE "InspirationOrigin" AS ENUM ('MANUAL', 'CAMPAIGN');

-- CreateEnum
CREATE TYPE "RefreshTargetKind" AS ENUM ('PUBLIC_CREATOR', 'CONNECTED_ACCOUNT');

-- CreateEnum
CREATE TYPE "TrendingFormatNicheKind" AS ENUM ('CURRENT', 'EXPERIMENTAL');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'APPROVED', 'SENT', 'CONFIRMED', 'FAILED');

-- CreateEnum
CREATE TYPE "DebugRequestStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "MessagingPlatform" AS ENUM ('DISCORD', 'SLACK');

-- CreateEnum
CREATE TYPE "FeedbackCategory" AS ENUM ('BUG', 'FEATURE_REQUEST', 'USABILITY', 'OTHER');

-- CreateEnum
CREATE TYPE "FeedbackStatus" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "PayCycleStatus" AS ENUM ('OPEN', 'CLOSED', 'PAID');

-- CreateEnum
CREATE TYPE "PayCyclePayoutRoute" AS ENUM ('CONNECT', 'WISE_BATCH', 'LEGACY_MANUAL');

-- CreateEnum
CREATE TYPE "ConnectedPayoutAccountStatus" AS ENUM ('NOT_STARTED', 'PENDING', 'RESTRICTED', 'READY', 'DISABLED');

-- CreateEnum
CREATE TYPE "BrandFundingSourceStatus" AS ENUM ('PENDING', 'VERIFYING', 'ACTIVE', 'FAILED', 'DISABLED');

-- CreateEnum
CREATE TYPE "PayCycleFundingStatus" AS ENUM ('PENDING', 'PAYMENT_PROCESSING', 'PAYMENT_SUCCEEDED', 'FUNDS_AVAILABLE', 'FAILED', 'DISPUTED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "PayoutTransferStatus" AS ENUM ('PENDING', 'INELIGIBLE', 'PROCESSING', 'TRANSFERRED', 'FAILED', 'REVERSED');

-- CreateEnum
CREATE TYPE "PayoutBankStatus" AS ENUM ('UNKNOWN', 'IN_TRANSIT', 'PAID', 'FAILED');

-- CreateEnum
CREATE TYPE "BrandPayoutMethod" AS ENUM ('STRIPE_CONNECT', 'WISE');

-- CreateEnum
CREATE TYPE "PortfolioStatus" AS ENUM ('PENDING', 'GENERATING', 'LIVE_TRIAL', 'PAID', 'GENERATION_FAILED', 'TAKEN_DOWN', 'DELETED');

-- CreateEnum
CREATE TYPE "PortfolioJobType" AS ENUM ('INITIAL', 'REGENERATION');

-- CreateEnum
CREATE TYPE "PortfolioJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'NEEDS_APPROVAL');

-- CreateEnum
CREATE TYPE "PortfolioAssetKind" AS ENUM ('PROFILE_PIC', 'LIFESTYLE', 'METRIC_SCREENSHOT', 'VIRAL_SCREENSHOT', 'EXAMPLE_VIDEO', 'BRAND_LOGO', 'HERO_BG');

-- CreateEnum
CREATE TYPE "PortfolioBrandSource" AS ENUM ('ADMIN', 'USER_SUBMITTED');

-- CreateEnum
CREATE TYPE "PortfolioBrandStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PortfolioMagicLinkPurpose" AS ENUM ('STATUS', 'MANAGE');

-- CreateEnum
CREATE TYPE "CreatorInquiryStatus" AS ENUM ('NEW', 'READ', 'ARCHIVED', 'SPAM');

-- CreateEnum
CREATE TYPE "LessonContentType" AS ENUM ('VIDEO', 'PDF', 'TEXT');

-- CreateEnum
CREATE TYPE "RoadmapStepKind" AS ENUM ('LESSON', 'TODO', 'MODULE');

-- CreateEnum
CREATE TYPE "RoadmapStepFieldType" AS ENUM ('TEXT', 'NUMBER', 'URL', 'PHONE', 'EMAIL');

-- CreateEnum
CREATE TYPE "RoadmapStepFieldMapping" AS ENUM ('NONE', 'PORTFOLIO_URL', 'PHONE');

-- CreateEnum
CREATE TYPE "UltraApplicationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'WAITLISTED');

-- CreateEnum
CREATE TYPE "WarmupTaskStatus" AS ENUM ('PENDING', 'CLAIMED', 'DONE', 'QA_PASSED', 'QA_FAILED');

-- CreateEnum
CREATE TYPE "ReferralAttributionStatus" AS ENUM ('CLICKED', 'SIGNED_UP', 'CONVERTED', 'REVERSED', 'INVALID');

-- CreateEnum
CREATE TYPE "ReferralCommissionStatus" AS ENUM ('PENDING', 'APPROVED', 'PAID', 'REVERSED');

-- CreateEnum
CREATE TYPE "ReferralWithdrawalStatus" AS ENUM ('PENDING', 'PROCESSING', 'PAID', 'FAILED');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'ISSUING', 'ISSUED', 'PAID', 'VOID');

-- CreateEnum
CREATE TYPE "InvoiceStructure" AS ENUM ('SEAT_BASED', 'FLAT_MONTHLY');

-- CreateEnum
CREATE TYPE "CommunityOpportunityKind" AS ENUM ('OPPORTUNITY', 'REFERRAL');

-- CreateEnum
CREATE TYPE "CommunityOpportunityStatus" AS ENUM ('PENDING', 'OPEN', 'CLOSED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CommunityOpportunityApplicationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED');

-- CreateEnum
CREATE TYPE "CommunityOpportunityCloseReason" AS ENUM ('MANUAL', 'FULL');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "image" TEXT,
    "passwordHash" TEXT,
    "plan" "Plan" NOT NULL DEFAULT 'FREE',
    "stripeCustomerId" TEXT,
    "stripeSubscriptionId" TEXT,
    "stripePriceId" TEXT,
    "planExpiresAt" TIMESTAMP(3),
    "trialEndsAt" TIMESTAMP(3),
    "trialPostsUsed" INTEGER NOT NULL DEFAULT 0,
    "trialCampaignsUsed" INTEGER NOT NULL DEFAULT 0,
    "trialDecisionMade" BOOLEAN NOT NULL DEFAULT false,
    "creatorTrialGrantedAt" TIMESTAMP(3),
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "onboardingCompleted" BOOLEAN NOT NULL DEFAULT false,
    "verificationCode" TEXT,
    "verificationExpiry" TIMESTAMP(3),
    "isCoachingAccount" BOOLEAN NOT NULL DEFAULT false,
    "dashboardRefreshCount" INTEGER NOT NULL DEFAULT 0,
    "dashboardRefreshDate" TIMESTAMP(3),
    "dailyUploadCount" INTEGER NOT NULL DEFAULT 0,
    "dailyUploadDate" TIMESTAMP(3),
    "xp" INTEGER NOT NULL DEFAULT 0,
    "level" INTEGER NOT NULL DEFAULT 1,
    "tier" INTEGER NOT NULL DEFAULT 1,
    "streak" INTEGER NOT NULL DEFAULT 0,
    "lastActiveDate" TIMESTAMP(3),
    "soundEnabled" BOOLEAN NOT NULL DEFAULT true,
    "adminRole" "UserRole" NOT NULL DEFAULT 'USER',
    "emailOnPostSuccess" BOOLEAN NOT NULL DEFAULT true,
    "emailOnPostFailure" BOOLEAN NOT NULL DEFAULT true,
    "emailOnAccountAlerts" BOOLEAN NOT NULL DEFAULT true,
    "emailOnEarnings" BOOLEAN NOT NULL DEFAULT true,
    "emailOnCampaignUpdates" BOOLEAN NOT NULL DEFAULT true,
    "emailOnPostReminder" BOOLEAN NOT NULL DEFAULT true,
    "emailOnCreatorAlerts" BOOLEAN NOT NULL DEFAULT true,
    "emailOnOpsAlerts" BOOLEAN NOT NULL DEFAULT true,
    "emailOnPerformance" BOOLEAN NOT NULL DEFAULT true,
    "autoLoadTrendingFormats" BOOLEAN NOT NULL DEFAULT true,
    "showDashboardAlerts" BOOLEAN NOT NULL DEFAULT true,
    "showNotificationBell" BOOLEAN NOT NULL DEFAULT true,
    "brandPayoutMethod" "BrandPayoutMethod" NOT NULL DEFAULT 'STRIPE_CONNECT',
    "roadmapEnabled" BOOLEAN NOT NULL DEFAULT true,
    "alertsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "opportunitiesEnabled" BOOLEAN NOT NULL DEFAULT true,
    "emailDeliveryStatus" TEXT NOT NULL DEFAULT 'ok',
    "emailDeliveryUpdatedAt" TIMESTAMP(3),
    "role" "AccountRole" NOT NULL DEFAULT 'CREATOR',
    "brandName" TEXT,
    "brandLogo" TEXT,
    "brandColors" JSONB,
    "brandWebsite" TEXT,
    "brandRole" TEXT,
    "brandCompanySize" TEXT,
    "brandSlug" TEXT,
    "brandSeats" INTEGER NOT NULL DEFAULT 1,
    "orgType" "OrgType" NOT NULL DEFAULT 'BRAND',
    "isPlatformOrg" BOOLEAN NOT NULL DEFAULT false,
    "marketplaceSlug" TEXT,
    "marketplaceHidden" BOOLEAN NOT NULL DEFAULT false,
    "creatorHeadline" VARCHAR(160),
    "creatorBio" VARCHAR(1000),
    "isCreatorEnabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "payoutAccountCountryIntent" TEXT,
    "brandId" TEXT,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrustedDevice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "lastIp" TEXT,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrustedDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "sessionToken" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerificationToken" (
    "identifier" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "color" TEXT NOT NULL DEFAULT '#6366f1',
    "brandId" TEXT,
    "inviteCode" TEXT,
    "payCycleFrequency" TEXT,
    "logo" TEXT,
    "brandContactNote" TEXT,
    "isJoinable" BOOLEAN NOT NULL DEFAULT false,
    "masterCampaignId" TEXT,
    "isMaster" BOOLEAN NOT NULL DEFAULT false,
    "nicheId" TEXT,
    "payCycleAnchorDay" INTEGER,
    "payCycleAnchorWeekday" INTEGER,
    "payCycleAnchorDays" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "requireApproval" BOOLEAN NOT NULL DEFAULT false,
    "approvalMode" TEXT NOT NULL DEFAULT 'NONE',
    "defaultHashtags" TEXT,
    "notes" TEXT,
    "paymentPerVideo" DECIMAL(12,2),
    "basePayMinViews" INTEGER NOT NULL DEFAULT 0,
    "viewBonuses" JSONB,
    "viewBonusMode" TEXT NOT NULL DEFAULT 'REPLACE',
    "cpmRate" DECIMAL(12,4),
    "cpmViewUnit" INTEGER NOT NULL DEFAULT 1000,
    "cpmCapViews" INTEGER,
    "cpmTiers" JSONB,
    "cpmMode" TEXT NOT NULL DEFAULT 'ADD',
    "cpmMinViews" INTEGER,
    "tierEvaluationMode" TEXT NOT NULL DEFAULT 'PER_VIDEO',
    "viewsRefreshCount" INTEGER NOT NULL DEFAULT 0,
    "viewsRefreshDate" TIMESTAMP(3),
    "dailyVideos" INTEGER NOT NULL DEFAULT 1,
    "postIntervalMin" INTEGER DEFAULT 120,
    "archivedAt" TIMESTAMP(3),
    "archiveReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConnectedAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "campaignId" TEXT,
    "platform" "Platform" NOT NULL,
    "platformUserId" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "accessToken" TEXT NOT NULL,
    "refreshToken" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "provider" TEXT NOT NULL DEFAULT 'META_DIRECT',
    "providerAccountId" TEXT,
    "displayName" TEXT,
    "profilePictureUrl" TEXT,
    "followersCount" INTEGER,
    "followsCount" INTEGER,
    "mediaCount" INTEGER,
    "biography" TEXT,
    "website" TEXT,
    "profileSyncedAt" TIMESTAMP(3),
    "fbPageId" TEXT,
    "fbPageName" TEXT,
    "pageAccessToken" TEXT,
    "browserCookies" TEXT,
    "cookieLinkedAt" TIMESTAMP(3),
    "cookieExpiresAt" TIMESTAMP(3),
    "autoWarmup" BOOLEAN NOT NULL DEFAULT false,
    "proxyUrl" TEXT,
    "fingerprintSeed" TEXT,
    "disconnectedAt" TIMESTAMP(3),
    "needsReauthAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConnectedAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SocialAccountFingerprint" (
    "id" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "platformUserId" TEXT NOT NULL,
    "firstUserId" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SocialAccountFingerprint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Video" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "thumbnailPath" TEXT,
    "sizeBytes" BIGINT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "durationSec" DOUBLE PRECISION,
    "driveFileId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Video_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScheduledPost" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "campaignId" TEXT,
    "videoId" TEXT,
    "description" TEXT NOT NULL,
    "script" TEXT,
    "hashtags" TEXT,
    "firstComment" TEXT,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "recordWarmup" BOOLEAN NOT NULL DEFAULT false,
    "warmupScheduled" BOOLEAN NOT NULL DEFAULT false,
    "publishJobId" TEXT,
    "rejectionReason" TEXT,
    "status" "PostStatus" NOT NULL DEFAULT 'SCHEDULED',
    "creativePhase" "CreativePhase" NOT NULL DEFAULT 'NOT_STARTED',
    "manualPostUrls" JSONB,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "referenceVideoType" "ReferenceVideoType",
    "referenceVideoId" TEXT,
    "referenceVideoSnapshot" JSONB,
    "ultraScriptDroppedAt" TIMESTAMP(3),
    "transcript" TEXT,
    "transcribedAt" TIMESTAMP(3),
    "filledFromDriveAt" TIMESTAMP(3),
    "editorState" TEXT NOT NULL DEFAULT 'NOT_STARTED',
    "editStartedAt" TIMESTAMP(3),
    "editDoneAt" TIMESTAMP(3),
    "editedByUserId" TEXT,
    "editRevisionCount" INTEGER NOT NULL DEFAULT 0,
    "footageApprovedAt" TIMESTAMP(3),
    "editNetMs" INTEGER NOT NULL DEFAULT 0,
    "editBreakCount" INTEGER NOT NULL DEFAULT 0,
    "vaSentToBrandAt" TIMESTAMP(3),
    "vaDecidedAt" TIMESTAMP(3),
    "isLate" BOOLEAN NOT NULL DEFAULT false,
    "trendingFormatId" TEXT,
    "scriptModel" TEXT,
    "scriptGeneratedAt" TIMESTAMP(3),
    "vaGridManaged" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScheduledPost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostTarget" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "connectedAccountId" TEXT NOT NULL,
    "platformPostId" TEXT,
    "providerPostId" TEXT,
    "status" "PostStatus" NOT NULL DEFAULT 'SCHEDULED',
    "publishedAt" TIMESTAMP(3),
    "viewCount" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "autoRetryAt" TIMESTAMP(3),
    "autoRetryCount" INTEGER NOT NULL DEFAULT 0,
    "tiktokPrivacyLevel" TEXT,
    "tiktokAllowComment" BOOLEAN NOT NULL DEFAULT false,
    "tiktokAllowDuet" BOOLEAN NOT NULL DEFAULT false,
    "tiktokAllowStitch" BOOLEAN NOT NULL DEFAULT false,
    "tiktokIsBrandOrganic" BOOLEAN NOT NULL DEFAULT false,
    "tiktokIsBrandedContent" BOOLEAN NOT NULL DEFAULT false,
    "youtubeTitle" TEXT,
    "youtubePrivacy" TEXT,
    "youtubeCategoryId" TEXT,
    "youtubeMadeForKids" BOOLEAN,
    "igTrialReelType" TEXT,

    CONSTRAINT "PostTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostLog" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "level" "LogLevel" NOT NULL DEFAULT 'INFO',
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EngagementSession" (
    "id" TEXT NOT NULL,
    "connectedAccountId" TEXT NOT NULL,
    "scheduledPostId" TEXT,
    "platform" "Platform" NOT NULL,
    "sessionType" TEXT NOT NULL,
    "status" "EngagementSessionStatus" NOT NULL DEFAULT 'PENDING',
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "error" TEXT,
    "recordingUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EngagementSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EngagementAction" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "action" "EngagementActionType" NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EngagementAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SiteSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "prePostScrollMin" INTEGER NOT NULL DEFAULT 5,
    "postPostScrollMin" INTEGER NOT NULL DEFAULT 5,
    "maxFreeRefreshes" INTEGER NOT NULL DEFAULT 1,
    "maxProRefreshes" INTEGER NOT NULL DEFAULT 3,
    "maxMaxRefreshes" INTEGER NOT NULL DEFAULT 5,
    "viewFreezeDays" INTEGER NOT NULL DEFAULT 30,
    "maintenanceMode" BOOLEAN NOT NULL DEFAULT false,
    "stripeConnectEnabled" BOOLEAN NOT NULL DEFAULT true,
    "wisePayoutsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "inspirationAutoRefresh" BOOLEAN NOT NULL DEFAULT true,
    "inspirationRefreshHour" INTEGER NOT NULL DEFAULT 3,
    "inspirationMaxScrapePerRun" INTEGER NOT NULL DEFAULT 100,
    "autoRefreshEnabled" BOOLEAN NOT NULL DEFAULT true,
    "autoRefreshHour" INTEGER NOT NULL DEFAULT 6,
    "refreshOrchestratorHour" INTEGER,
    "costOverrides" JSONB NOT NULL DEFAULT '{}',
    "brandSeatPriceUsd" DECIMAL(12,2) NOT NULL DEFAULT 49,
    "brandCalendlyUrl" TEXT,
    "opsAlertEmails" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SiteSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformPost" (
    "id" TEXT NOT NULL,
    "connectedAccountId" TEXT NOT NULL,
    "platformPostId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "caption" TEXT,
    "mediaUrl" TEXT,
    "permalinkUrl" TEXT,
    "mediaType" TEXT,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "shareCount" INTEGER NOT NULL DEFAULT 0,
    "savedCount" INTEGER NOT NULL DEFAULT 0,
    "postedAt" TIMESTAMP(3) NOT NULL,
    "viewsFrozen" BOOLEAN NOT NULL DEFAULT false,
    "excludeFromEarnings" BOOLEAN NOT NULL DEFAULT false,
    "markedIrrelevantAt" TIMESTAMP(3),
    "markedIrrelevantBy" TEXT,
    "paymentPerVideoSnapshot" DECIMAL(12,2),
    "basePayMinViewsSnapshot" INTEGER NOT NULL DEFAULT 0,
    "viewBonusesSnapshot" JSONB,
    "viewBonusModeSnapshot" TEXT NOT NULL DEFAULT 'REPLACE',
    "cpmRateSnapshot" DECIMAL(12,4),
    "cpmViewUnitSnapshot" INTEGER NOT NULL DEFAULT 1000,
    "cpmCapViewsSnapshot" INTEGER,
    "cpmTiersSnapshot" JSONB,
    "cpmModeSnapshot" TEXT NOT NULL DEFAULT 'ADD',
    "cpmMinViewsSnapshot" INTEGER,
    "tierEvaluationModeSnapshot" TEXT NOT NULL DEFAULT 'PER_VIDEO',
    "manualEarningsOverride" DECIMAL(12,2),
    "overrideSource" TEXT,
    "overrideOriginalCents" INTEGER,
    "overrideReason" TEXT,
    "milestoneEmailedViews" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "scheduledPostTargetId" TEXT,
    "viewsSyncedAt" TIMESTAMP(3),

    CONSTRAINT "PlatformPost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicCreator" (
    "id" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "username" TEXT NOT NULL,
    "displayName" TEXT,
    "profilePicUrl" TEXT,
    "followerCount" INTEGER,
    "lastScrapedAt" TIMESTAMP(3),
    "scrapeError" TEXT,
    "graphApiUnavailable" BOOLEAN NOT NULL DEFAULT false,
    "isPopular" BOOLEAN NOT NULL DEFAULT false,
    "popularNicheId" TEXT,
    "popularRank" INTEGER NOT NULL DEFAULT 0,
    "igUserId" TEXT,
    "igUserIdResolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicCreator_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicCreatorVideo" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "platformVideoId" TEXT NOT NULL,
    "caption" TEXT,
    "thumbnailUrl" TEXT,
    "mediaUrl" TEXT,
    "postUrl" TEXT NOT NULL,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "postedAt" TIMESTAMP(3) NOT NULL,
    "transcript" TEXT,
    "hook" TEXT,
    "format" TEXT,
    "embedding" vector(1536),
    "enrichedAt" TIMESTAMP(3),
    "asrDeferredUntil" TIMESTAMP(3),
    "unEnrichable" BOOLEAN NOT NULL DEFAULT false,
    "unEnrichableReason" TEXT,
    "unEnrichableCheckedAt" TIMESTAMP(3),
    "lastMetricSyncAt" TIMESTAMP(3),
    "retiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicCreatorVideo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshTarget" (
    "id" TEXT NOT NULL,
    "kind" "RefreshTargetKind" NOT NULL,
    "dedupKey" TEXT NOT NULL,
    "publicCreatorId" TEXT,
    "connectedAccountId" TEXT,
    "lastRefreshedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RefreshTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshTag" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RefreshTag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshTagOnTarget" (
    "tagId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefreshTagOnTarget_pkey" PRIMARY KEY ("tagId","targetId")
);

-- CreateTable
CREATE TABLE "CampaignRefreshLink" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "origin" "InspirationOrigin" NOT NULL DEFAULT 'CAMPAIGN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignRefreshLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Niche" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Niche_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrendingFormat" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "autoGenerated" BOOLEAN NOT NULL DEFAULT false,
    "discoveredAt" TIMESTAMP(3),
    "clusterEmbedding" vector(1536),
    "descriptionEmbedding" vector(1536),
    "clusterMemberCount" INTEGER,
    "clusterHash" TEXT,

    CONSTRAINT "TrendingFormat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrendingFormatNiche" (
    "id" TEXT NOT NULL,
    "formatId" TEXT NOT NULL,
    "nicheId" TEXT NOT NULL,
    "kind" "TrendingFormatNicheKind" NOT NULL,

    CONSTRAINT "TrendingFormatNiche_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrendingFormatExampleVideo" (
    "id" TEXT NOT NULL,
    "formatId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "postUrl" TEXT NOT NULL,
    "platformVideoId" TEXT,
    "caption" TEXT,
    "thumbnailUrl" TEXT,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "postedAt" TIMESTAMP(3),
    "fetchStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "fetchError" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrendingFormatExampleVideo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrendVideo" (
    "id" TEXT NOT NULL,
    "nicheId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "platformVideoId" TEXT NOT NULL,
    "creatorHandle" TEXT NOT NULL,
    "caption" TEXT,
    "thumbnailUrl" TEXT,
    "mediaUrl" TEXT,
    "postUrl" TEXT NOT NULL,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "postedAt" TIMESTAMP(3) NOT NULL,
    "discoveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "transcript" TEXT,
    "hook" TEXT,
    "format" TEXT,
    "embedding" vector(1536),
    "enrichedAt" TIMESTAMP(3),
    "asrDeferredUntil" TIMESTAMP(3),
    "unEnrichable" BOOLEAN NOT NULL DEFAULT false,
    "unEnrichableReason" TEXT,
    "unEnrichableCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrendVideo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrendVideoMetric" (
    "id" TEXT NOT NULL,
    "trendVideoId" TEXT NOT NULL,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrendVideoMetric_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrendAskQuery" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "citations" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrendAskQuery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" TEXT NOT NULL,
    "brandId" TEXT,
    "creatorId" TEXT,
    "campaignId" TEXT,
    "payCycleId" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "method" TEXT NOT NULL,
    "provider" TEXT,
    "providerPayoutId" TEXT,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "referenceId" TEXT,
    "wiseEligibleAtClose" BOOLEAN NOT NULL DEFAULT false,
    "failureReason" TEXT,
    "approvedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "note" TEXT,
    "deletedBrandEmail" TEXT,
    "deletedBrandName" TEXT,
    "deletedCreatorEmail" TEXT,
    "deletedCreatorName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnifiedVideo" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "label" TEXT,
    "videoId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UnifiedVideo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnifiedVideoLink" (
    "id" TEXT NOT NULL,
    "unifiedVideoId" TEXT NOT NULL,
    "platformPostId" TEXT NOT NULL,
    "manualOverride" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "UnifiedVideoLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformPostHash" (
    "id" TEXT NOT NULL,
    "platformPostId" TEXT NOT NULL,
    "hashAlgorithm" TEXT NOT NULL DEFAULT 'dhash',
    "hashValue" TEXT NOT NULL,
    "hashFailed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformPostHash_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchExclusion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "platformPostIdA" TEXT NOT NULL,
    "platformPostIdB" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MatchExclusion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DebugRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userEmail" TEXT NOT NULL,
    "userName" TEXT,
    "userPlan" TEXT NOT NULL,
    "userAgent" TEXT,
    "pageUrl" TEXT NOT NULL,
    "errorMessage" TEXT NOT NULL,
    "userNote" TEXT,
    "errorLogs" JSONB,
    "status" "DebugRequestStatus" NOT NULL DEFAULT 'OPEN',
    "adminNote" TEXT,
    "totalPosts" INTEGER NOT NULL DEFAULT 0,
    "totalVideos" INTEGER NOT NULL DEFAULT 0,
    "connectedAccounts" INTEGER NOT NULL DEFAULT 0,
    "totalCampaigns" INTEGER NOT NULL DEFAULT 0,
    "accountAge" INTEGER NOT NULL DEFAULT 0,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DebugRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignMessaging" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "platform" "MessagingPlatform" NOT NULL,
    "guildId" TEXT,
    "guildName" TEXT,
    "channelId" TEXT,
    "channelName" TEXT,
    "botAccessToken" TEXT,
    "slackTeamId" TEXT,
    "slackTeamName" TEXT,
    "slackChannelId" TEXT,
    "slackChannelName" TEXT,
    "slackBotToken" TEXT,
    "feedbackChannelId" TEXT,
    "feedbackChannelName" TEXT,
    "winsChannelId" TEXT,
    "winsChannelName" TEXT,
    "alertRouting" JSONB,
    "approvalRequired" BOOLEAN NOT NULL DEFAULT false,
    "approvalTimeoutAction" TEXT NOT NULL DEFAULT 'AUTO_APPROVE',
    "mentionUserIds" TEXT[],
    "mentionRoleIds" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignMessaging_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreatorApprovalChannel" (
    "id" TEXT NOT NULL,
    "campaignMessagingId" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "channelName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreatorApprovalChannel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalRecord" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "platform" "MessagingPlatform" NOT NULL,
    "messageId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApprovalRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DriveWatchFolder" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "folderId" TEXT NOT NULL,
    "folderName" TEXT NOT NULL,
    "rawFolderId" TEXT,
    "rawFolderName" TEXT,
    "readyFolderId" TEXT,
    "readyFolderName" TEXT,
    "rawCursorAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "scheduleInterval" INTEGER,
    "scheduleStartTime" TEXT,
    "customTimes" TEXT,
    "timezone" TEXT,
    "autoApprove" BOOLEAN NOT NULL DEFAULT true,
    "postToAccountIds" TEXT[],
    "youtubePrivacy" TEXT,
    "youtubeCategoryId" TEXT,
    "youtubeMadeForKids" BOOLEAN,
    "tiktokPrivacyLevel" TEXT,
    "tiktokAllowComment" BOOLEAN NOT NULL DEFAULT true,
    "tiktokAllowDuet" BOOLEAN NOT NULL DEFAULT false,
    "tiktokAllowStitch" BOOLEAN NOT NULL DEFAULT false,
    "tiktokIsBrandOrganic" BOOLEAN NOT NULL DEFAULT false,
    "tiktokIsBrandedContent" BOOLEAN NOT NULL DEFAULT false,
    "igTrialReelType" TEXT,
    "driveAccessToken" TEXT,
    "driveRefreshToken" TEXT,
    "driveTokenExpiry" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DriveWatchFolder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Feedback" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userEmail" TEXT NOT NULL,
    "userName" TEXT,
    "category" "FeedbackCategory" NOT NULL,
    "message" TEXT NOT NULL,
    "pageUrl" TEXT,
    "userAgent" TEXT,
    "screenshotPath" TEXT,
    "status" "FeedbackStatus" NOT NULL DEFAULT 'OPEN',
    "adminNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BrandMembership" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "roadmapInactiveAlertedAt" TIMESTAMP(3),
    "phone" TEXT,
    "meetingDayOfWeek" INTEGER,
    "meetingTime" TEXT,
    "portfolioUrl" TEXT,
    "discordDigestEnabled" BOOLEAN NOT NULL DEFAULT true,
    "discordDigestSentDay" INTEGER,
    "preferredEditorUserId" TEXT,

    CONSTRAINT "BrandMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreatorViewSnapshot" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "day" INTEGER NOT NULL,
    "totalViews" INTEGER NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreatorViewSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BrandMonthlyDownloads" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "downloads" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BrandMonthlyDownloads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImpersonationSession" (
    "id" TEXT NOT NULL,
    "leaderId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "ImpersonationSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdminImpersonationSession" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "targetUserId" TEXT NOT NULL,
    "reason" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "AdminImpersonationSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BrandTeamMember" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'MANAGER',
    "invitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "emailOnCreatorAlerts" BOOLEAN NOT NULL DEFAULT true,
    "roadmapAlertsEnabled" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "BrandTeamMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayCycle" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "frequency" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "status" "PayCycleStatus" NOT NULL DEFAULT 'OPEN',
    "totalAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "closedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payoutRoute" "PayCyclePayoutRoute",

    CONSTRAINT "PayCycle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayCycleViewSnapshot" (
    "id" TEXT NOT NULL,
    "payCycleId" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "capturedById" TEXT,
    "totalViews" INTEGER NOT NULL DEFAULT 0,
    "totalOwed" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "entries" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "PayCycleViewSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayCycleEntry" (
    "id" TEXT NOT NULL,
    "payCycleId" TEXT NOT NULL,
    "creatorId" TEXT,
    "videoCount" INTEGER NOT NULL DEFAULT 0,
    "totalViews" INTEGER NOT NULL DEFAULT 0,
    "basePay" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "bonusPay" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "cpmPay" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "totalPay" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayCycleEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConnectedPayoutAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "stripeAccountId" TEXT NOT NULL,
    "country" TEXT NOT NULL DEFAULT 'US',
    "payoutsEnabled" BOOLEAN NOT NULL DEFAULT false,
    "transfersActive" BOOLEAN NOT NULL DEFAULT false,
    "detailsSubmitted" BOOLEAN NOT NULL DEFAULT false,
    "disabledReason" TEXT,
    "requirementsCurrentlyDue" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "requirementsPastDue" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "externalAccountLast4" TEXT,
    "payoutScheduleJson" JSONB,
    "status" "ConnectedPayoutAccountStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "lastSyncedEventAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConnectedPayoutAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BrandFundingSource" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "stripeCustomerId" TEXT NOT NULL,
    "stripePaymentMethodId" TEXT,
    "bankLast4" TEXT,
    "accountHolderType" TEXT,
    "stripeMandateId" TEXT,
    "mandateVersion" TEXT,
    "mandateAcceptedAt" TIMESTAMP(3),
    "mandateAcceptedIp" TEXT,
    "status" "BrandFundingSourceStatus" NOT NULL DEFAULT 'PENDING',
    "financialConnectionsAccountId" TEXT,
    "balanceCents" INTEGER,
    "balanceCurrency" TEXT,
    "balanceAsOf" TIMESTAMP(3),
    "balanceFetchedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BrandFundingSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SapientScan" (
    "id" TEXT NOT NULL,
    "scanId" TEXT,
    "userId" TEXT NOT NULL,
    "model" TEXT NOT NULL DEFAULT 'mary',
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "source" TEXT NOT NULL,
    "sourceId" TEXT,
    "videoUrl" TEXT NOT NULL,
    "title" TEXT,
    "overallScore" INTEGER,
    "grade" TEXT,
    "durationSec" INTEGER,
    "summary" TEXT,
    "timeline" JSONB,
    "moments" JSONB,
    "manipulation" JSONB,
    "buyMoments" JSONB,
    "viewOutlookTier" TEXT,
    "viewOutlookLeaning" TEXT,
    "engagementScore" INTEGER,
    "buyIntentScore" INTEGER,
    "persuasionScore" INTEGER,
    "insights" JSONB,
    "calibrationVersion" TEXT,
    "costCents" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "SapientScan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayCycleFunding" (
    "id" TEXT NOT NULL,
    "payCycleId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "totalAmountCents" INTEGER NOT NULL,
    "creatorAmountCents" INTEGER,
    "achFeeCents" INTEGER,
    "payoutFeesCents" INTEGER,
    "crossBorderFeesCents" INTEGER,
    "fxEstimateCents" INTEGER,
    "stripePaymentIntentId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "status" "PayCycleFundingStatus" NOT NULL DEFAULT 'PENDING',
    "availableAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayCycleFunding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayoutTransfer" (
    "id" TEXT NOT NULL,
    "payCycleFundingId" TEXT NOT NULL,
    "payCycleId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "stripeTransferId" TEXT,
    "transferStatus" "PayoutTransferStatus" NOT NULL DEFAULT 'PENDING',
    "payoutStatus" "PayoutBankStatus" NOT NULL DEFAULT 'UNKNOWN',
    "stripePayoutId" TEXT,
    "eventCreated" INTEGER,
    "payoutStatusUpdatedAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayoutTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreatorPaymentOverride" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "paymentPerVideo" DECIMAL(12,2),
    "basePayMinViews" INTEGER,
    "viewBonuses" JSONB,
    "viewBonusMode" TEXT,
    "cpmRate" DECIMAL(12,4),
    "cpmViewUnit" INTEGER,
    "cpmCapViews" INTEGER,
    "cpmTiers" JSONB,
    "cpmMode" TEXT,
    "cpmMinViews" INTEGER,
    "tierEvaluationMode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreatorPaymentOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SponsoredCampaignClick" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clickedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SponsoredCampaignClick_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignDocument" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'GENERAL',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostComment" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostComment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BrandInvite" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "acceptedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BrandInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamInvite" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "maxUses" INTEGER,
    "useCount" INTEGER NOT NULL DEFAULT 0,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "linkUrl" TEXT,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnrichmentBatchRun" (
    "id" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "expectedVideoIds" JSONB NOT NULL,
    "completedVideoIds" JSONB NOT NULL DEFAULT '[]',
    "terminalVideoIds" JSONB NOT NULL DEFAULT '[]',
    "formatDiscoveryTriggered" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "EnrichmentBatchRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentIntegration" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "paypalClientId" TEXT,
    "paypalClientSecret" TEXT,
    "paypalLive" BOOLEAN NOT NULL DEFAULT false,
    "paypalFlow" TEXT NOT NULL DEFAULT 'MANUAL',
    "paypalMerchantId" TEXT,
    "paypalPermissionsGranted" BOOLEAN NOT NULL DEFAULT false,
    "paypalOnboardingComplete" BOOLEAN NOT NULL DEFAULT false,
    "wiseApiToken" TEXT,
    "wiseProfileId" INTEGER,
    "wiseLive" BOOLEAN NOT NULL DEFAULT false,
    "connectedAt" TIMESTAMP(3),
    "lastTestedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentIntegration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreatorPayoutInfo" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreatorPayoutInfo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentTransaction" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerPayoutId" TEXT,
    "providerStatus" TEXT,
    "requestPayload" JSONB,
    "responsePayload" JSONB,
    "webhookEvents" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Portfolio" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "status" "PortfolioStatus" NOT NULL DEFAULT 'PENDING',
    "formData" JSONB NOT NULL,
    "briefVersion" INTEGER NOT NULL DEFAULT 1,
    "vercelProjectId" TEXT,
    "vercelDeploymentUrl" TEXT,
    "subdomain" TEXT,
    "customDomain" TEXT,
    "customDomainVerified" BOOLEAN NOT NULL DEFAULT false,
    "generationError" TEXT,
    "generationLogs" JSONB,
    "stripeCheckoutSessionId" TEXT,
    "stripePaymentIntentId" TEXT,
    "paidAt" TIMESTAMP(3),
    "trialStartedAt" TIMESTAMP(3),
    "trialEndsAt" TIMESTAMP(3),
    "takenDownAt" TIMESTAMP(3),
    "purgeAfter" TIMESTAMP(3),
    "regenerationCount" INTEGER NOT NULL DEFAULT 0,
    "regenLimit" INTEGER NOT NULL DEFAULT 5,
    "publicId" TEXT,
    "liveExamplesEnabled" BOOLEAN NOT NULL DEFAULT false,
    "liveExampleAccountIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "liveExampleUserId" TEXT,
    "userId" TEXT,
    "marketplaceListed" BOOLEAN NOT NULL DEFAULT false,
    "marketplaceTags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "headline" VARCHAR(160),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Portfolio_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PortfolioAsset" (
    "id" TEXT NOT NULL,
    "portfolioId" TEXT NOT NULL,
    "kind" "PortfolioAssetKind" NOT NULL,
    "storagePath" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "caption" TEXT,
    "brand" TEXT,
    "viewCount" TEXT,
    "category" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PortfolioAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PortfolioBrand" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "logoPath" TEXT NOT NULL,
    "websiteUrl" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT,
    "source" "PortfolioBrandSource" NOT NULL DEFAULT 'ADMIN',
    "status" "PortfolioBrandStatus" NOT NULL DEFAULT 'APPROVED',
    "mergedIntoId" TEXT,
    "submittedByPortfolioId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PortfolioBrand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PortfolioSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "priceUsd" DECIMAL(12,2) NOT NULL DEFAULT 50,
    "trialPreviewDays" INTEGER NOT NULL DEFAULT 3,
    "generationEnabled" BOOLEAN NOT NULL DEFAULT true,
    "apiFallbackEnabled" BOOLEAN NOT NULL DEFAULT false,
    "maxGenerationsPerDay" INTEGER NOT NULL DEFAULT 25,
    "defaultRegenLimit" INTEGER NOT NULL DEFAULT 5,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PortfolioSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PortfolioMagicLink" (
    "id" TEXT NOT NULL,
    "portfolioId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "purpose" "PortfolioMagicLinkPurpose" NOT NULL DEFAULT 'MANAGE',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PortfolioMagicLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PortfolioJob" (
    "id" TEXT NOT NULL,
    "portfolioId" TEXT NOT NULL,
    "type" "PortfolioJobType" NOT NULL,
    "bullJobId" TEXT,
    "status" "PortfolioJobStatus" NOT NULL DEFAULT 'QUEUED',
    "feedback" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "errorPhase" TEXT,
    "errorContext" JSONB,
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PortfolioJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PortfolioJobLog" (
    "id" TEXT NOT NULL,
    "portfolioJobId" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "level" TEXT NOT NULL,
    "message" TEXT NOT NULL,

    CONSTRAINT "PortfolioJobLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreatorInquiry" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "portfolioId" TEXT NOT NULL,
    "fromName" VARCHAR(120) NOT NULL,
    "fromEmail" VARCHAR(254) NOT NULL,
    "fromBrand" VARCHAR(160),
    "message" TEXT NOT NULL,
    "status" "CreatorInquiryStatus" NOT NULL DEFAULT 'NEW',
    "sourceIpHash" VARCHAR(64),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreatorInquiry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SavedCreator" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedCreator_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SystemAlert" (
    "id" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "context" JSONB,
    "contextTruncated" BOOLEAN NOT NULL DEFAULT false,
    "fingerprint" TEXT NOT NULL,
    "occurrenceCount" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recentOccurrences" JSONB,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "reopenCount" INTEGER NOT NULL DEFAULT 0,
    "lastDigestedAt" TIMESTAMP(3),
    "lastRolledCount" INTEGER,
    "entityType" TEXT,
    "entityId" TEXT,

    CONSTRAINT "SystemAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlertRollup" (
    "id" TEXT NOT NULL,
    "hourBucket" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "code" TEXT,
    "fingerprint" TEXT,
    "count" INTEGER NOT NULL DEFAULT 0,
    "distinctUsers" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AlertRollup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageSnapshot" (
    "id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "value" DOUBLE PRECISION,
    "limit" DOUBLE PRECISION,
    "pct" DOUBLE PRECISION,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsageSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StripeEvent" (
    "id" TEXT NOT NULL,
    "stripeEventId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "succeeded" BOOLEAN NOT NULL DEFAULT false,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,

    CONSTRAINT "StripeEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StripeEventLedger" (
    "id" TEXT NOT NULL,
    "stripeEventId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3),
    "payloadJson" JSONB NOT NULL,

    CONSTRAINT "StripeEventLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailOutbox" (
    "id" TEXT NOT NULL,
    "messageKey" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "htmlBody" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "provider" TEXT,
    "providerMessageId" TEXT,
    "attempts" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "lastError" TEXT,

    CONSTRAINT "EmailOutbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreatorTrendAlert" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "alertType" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'WARN',
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "context" JSONB,
    "period" TEXT NOT NULL DEFAULT '7d',
    "readAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),
    "cooldownUntil" TIMESTAMP(3) NOT NULL,
    "lastTriggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreatorTrendAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EditorTrendAlert" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "editorId" TEXT NOT NULL,
    "alertType" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'WARN',
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "context" JSONB,
    "period" TEXT NOT NULL DEFAULT '7d',
    "readAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),
    "cooldownUntil" TIMESTAMP(3) NOT NULL,
    "lastTriggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditorTrendAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VaTrendAlert" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "vaId" TEXT NOT NULL,
    "alertType" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'WARN',
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "context" JSONB,
    "period" TEXT NOT NULL DEFAULT '7d',
    "readAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),
    "cooldownUntil" TIMESTAMP(3) NOT NULL,
    "lastTriggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VaTrendAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignTrendAlert" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "alertType" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'WARN',
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "context" JSONB,
    "period" TEXT NOT NULL DEFAULT '7d',
    "readAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),
    "cooldownUntil" TIMESTAMP(3) NOT NULL,
    "lastTriggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignTrendAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Course" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Course_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourseModule" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CourseModule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Lesson" (
    "id" TEXT NOT NULL,
    "moduleId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "contentType" "LessonContentType" NOT NULL DEFAULT 'VIDEO',
    "videoPath" TEXT,
    "pdfPath" TEXT,
    "textContent" TEXT,
    "durationSec" INTEGER,
    "resources" JSONB,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Lesson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LessonProgress" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "watchedAt" TIMESTAMP(3),
    "lastPositionSec" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LessonProgress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Roadmap" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT 'Getting started',
    "published" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Roadmap_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoadmapWeek" (
    "id" TEXT NOT NULL,
    "roadmapId" TEXT NOT NULL,
    "weekNumber" INTEGER NOT NULL,
    "title" TEXT,

    CONSTRAINT "RoadmapWeek_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoadmapStep" (
    "id" TEXT NOT NULL,
    "roadmapId" TEXT NOT NULL,
    "kind" "RoadmapStepKind" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "week" INTEGER NOT NULL DEFAULT 1,
    "dueDayOffset" INTEGER NOT NULL DEFAULT 0,
    "startDayOffset" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "notifyTeamOnComplete" BOOLEAN NOT NULL DEFAULT false,
    "lessonId" TEXT,
    "moduleId" TEXT,

    CONSTRAINT "RoadmapStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoadmapStepField" (
    "id" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "type" "RoadmapStepFieldType" NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "mapping" "RoadmapStepFieldMapping" NOT NULL DEFAULT 'NONE',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoadmapStepField_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoadmapStepFieldResponse" (
    "id" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoadmapStepFieldResponse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoadmapStepProgress" (
    "id" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "completedAt" TIMESTAMP(3),
    "dueReminderSentAt" TIMESTAMP(3),
    "overdueSentAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoadmapStepProgress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreatorTodo" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "startDate" TIMESTAMP(3),
    "dueDate" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "dueReminderSentAt" TIMESTAMP(3),
    "overdueSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreatorTodo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SelfTodo" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "startDate" TIMESTAMP(3),
    "dueDate" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "dueReminderSentAt" TIMESTAMP(3),
    "overdueSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SelfTodo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WeeklyGoal" (
    "id" TEXT NOT NULL,
    "brandId" TEXT,
    "creatorId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "weekStartDate" TIMESTAMP(3) NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "dueReminderSentAt" TIMESTAMP(3),
    "overdueSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WeeklyGoal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UltraApplication" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "UltraApplicationStatus" NOT NULL DEFAULT 'PENDING',
    "notes" TEXT,
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedByAdminId" TEXT,

    CONSTRAINT "UltraApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VaAssignment" (
    "id" TEXT NOT NULL,
    "vaUserId" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "vpnRegion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VaAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VaProfile" (
    "id" TEXT NOT NULL,
    "vaUserId" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'America/Los_Angeles',
    "workingHours" JSONB,
    "maxCreators" INTEGER NOT NULL DEFAULT 3,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VaProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VaWarmupTask" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "vaUserId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "claimedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VaWarmupTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WarmupTask" (
    "id" TEXT NOT NULL,
    "vaUserId" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "connectedAccountId" TEXT NOT NULL,
    "day" INTEGER NOT NULL,
    "status" "WarmupTaskStatus" NOT NULL DEFAULT 'PENDING',
    "claimedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WarmupTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WarmupEntitlement" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "botRunEnabled" BOOLEAN NOT NULL DEFAULT false,
    "stripeSubscriptionId" TEXT,
    "stripePriceId" TEXT,
    "currentPeriodEnd" TIMESTAMP(3),
    "subscriptionCreatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WarmupEntitlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VaInvite" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "tokenHash" TEXT,
    "vaEmail" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VaInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EditorAssignment" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "editorUserId" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EditorAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EditTask" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "creatorUserId" TEXT NOT NULL,
    "campaignId" TEXT,
    "brandId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "editorUserId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "footageReadyAt" TIMESTAMP(3),
    "revisionNote" TEXT,
    "editRevisionCount" INTEGER NOT NULL DEFAULT 0,
    "lastNudgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EditBreak" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "editorUserId" TEXT NOT NULL,
    "editRevisionCount" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EditBreak_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostRevisionEvent" (
    "id" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "note" TEXT,
    "requestedByUserId" TEXT,
    "brandId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostRevisionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UltraLead" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "monthlyRevenue" INTEGER NOT NULL,
    "deals" INTEGER NOT NULL,
    "videosPerDay" INTEGER NOT NULL,
    "qualified" BOOLEAN NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UltraLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UltraWaitlist" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UltraWaitlist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralProgramSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "referrerRewardCents" INTEGER NOT NULL DEFAULT 2500,
    "referrerRewardProCents" INTEGER NOT NULL DEFAULT 2000,
    "referrerRewardMaxCents" INTEGER NOT NULL DEFAULT 3000,
    "attributionWindowDays" INTEGER NOT NULL DEFAULT 30,
    "minWithdrawalCents" INTEGER NOT NULL DEFAULT 2000,
    "stripeCouponId" TEXT,
    "stripePromotionCodeId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReferralProgramSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreatorReferralCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "stripePromotionCodeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreatorReferralCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralAttribution" (
    "id" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "referredUserId" TEXT,
    "referralCodeId" TEXT NOT NULL,
    "status" "ReferralAttributionStatus" NOT NULL DEFAULT 'CLICKED',
    "clickedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "signedUpAt" TIMESTAMP(3),
    "convertedAt" TIMESTAMP(3),
    "invalidReason" TEXT,
    "stripeSubscriptionId" TEXT,
    "stripeCustomerId" TEXT,
    "ipHash" TEXT,
    "clickIpHash" TEXT,
    "signupIpHash" TEXT,
    "referredPaymentMethodFingerprint" TEXT,
    "fraudFlags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isSelfReferral" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReferralAttribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralCommission" (
    "id" TEXT NOT NULL,
    "attributionId" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "status" "ReferralCommissionStatus" NOT NULL DEFAULT 'PENDING',
    "idempotencyKey" TEXT NOT NULL,
    "paidAt" TIMESTAMP(3),
    "withdrawalId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReferralCommission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralWithdrawal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "status" "ReferralWithdrawalStatus" NOT NULL DEFAULT 'PENDING',
    "stripeTransferId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ReferralWithdrawal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'DRAFT',
    "structure" "InvoiceStructure" NOT NULL,
    "seats" INTEGER,
    "perSeat" DECIMAL(12,2),
    "flatMonthly" DECIMAL(12,2),
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "invoiceDate" TIMESTAMP(3) NOT NULL,
    "dueDate" TIMESTAMP(3),
    "terms" TEXT NOT NULL DEFAULT 'Due on receipt',
    "periodLabel" TEXT,
    "subtotal" DECIMAL(12,2) NOT NULL,
    "tax" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL,
    "paymentMethods" TEXT[] DEFAULT ARRAY['PAYPAL', 'WISE', 'ACH', 'WIRE']::TEXT[],
    "notes" TEXT,
    "billToName" TEXT NOT NULL,
    "billToEmail" TEXT,
    "billToLine" TEXT,
    "coverNote" TEXT,
    "s3Path" TEXT,
    "issuanceAttemptId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "issuedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceLineItem" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "quantity" DECIMAL(12,2) NOT NULL DEFAULT 1,
    "unitAmount" DECIMAL(12,2) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "InvoiceLineItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityOpportunity" (
    "id" TEXT NOT NULL,
    "communityId" TEXT NOT NULL,
    "postedByUserId" TEXT,
    "title" VARCHAR(200) NOT NULL,
    "description" VARCHAR(2000),
    "niches" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "videoType" VARCHAR(100),
    "bonuses" VARCHAR(500),
    "payRange" VARCHAR(120),
    "deadline" TIMESTAMP(3),
    "slots" INTEGER,
    "externalLink" VARCHAR(2048),
    "kind" "CommunityOpportunityKind" NOT NULL,
    "status" "CommunityOpportunityStatus" NOT NULL DEFAULT 'PENDING',
    "closeReason" "CommunityOpportunityCloseReason",
    "openedAt" TIMESTAMP(3),
    "moderatedAt" TIMESTAMP(3),
    "moderatedByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunityOpportunity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityOpportunityApplication" (
    "id" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "communityId" TEXT NOT NULL,
    "applicantId" TEXT,
    "status" "CommunityOpportunityApplicationStatus" NOT NULL DEFAULT 'PENDING',
    "decisionVersion" INTEGER NOT NULL DEFAULT 0,
    "note" VARCHAR(1000),
    "decidedAt" TIMESTAMP(3),
    "decidedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunityOpportunityApplication_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_stripeCustomerId_key" ON "User"("stripeCustomerId");

-- CreateIndex
CREATE UNIQUE INDEX "User_brandSlug_key" ON "User"("brandSlug");

-- CreateIndex
CREATE UNIQUE INDEX "User_marketplaceSlug_key" ON "User"("marketplaceSlug");

-- CreateIndex
CREATE INDEX "User_brandId_idx" ON "User"("brandId");

-- CreateIndex
CREATE INDEX "TrustedDevice_userId_idx" ON "TrustedDevice"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "TrustedDevice_userId_deviceId_key" ON "TrustedDevice"("userId", "deviceId");

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_provider_providerAccountId_key" ON "Account"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "Session_sessionToken_key" ON "Session"("sessionToken");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_token_key" ON "VerificationToken"("token");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_identifier_token_key" ON "VerificationToken"("identifier", "token");

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_inviteCode_key" ON "Campaign"("inviteCode");

-- CreateIndex
CREATE INDEX "Campaign_userId_name_idx" ON "Campaign"("userId", "name");

-- CreateIndex
CREATE INDEX "Campaign_brandId_idx" ON "Campaign"("brandId");

-- CreateIndex
CREATE INDEX "Campaign_userId_archivedAt_idx" ON "Campaign"("userId", "archivedAt");

-- CreateIndex
CREATE INDEX "Campaign_brandId_isJoinable_idx" ON "Campaign"("brandId", "isJoinable");

-- CreateIndex
CREATE INDEX "Campaign_masterCampaignId_idx" ON "Campaign"("masterCampaignId");

-- CreateIndex
CREATE INDEX "ConnectedAccount_userId_disconnectedAt_idx" ON "ConnectedAccount"("userId", "disconnectedAt");

-- CreateIndex
CREATE INDEX "ConnectedAccount_campaignId_idx" ON "ConnectedAccount"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "ConnectedAccount_userId_platform_platformUserId_key" ON "ConnectedAccount"("userId", "platform", "platformUserId");

-- CreateIndex
CREATE INDEX "SocialAccountFingerprint_firstUserId_idx" ON "SocialAccountFingerprint"("firstUserId");

-- CreateIndex
CREATE UNIQUE INDEX "SocialAccountFingerprint_platform_platformUserId_key" ON "SocialAccountFingerprint"("platform", "platformUserId");

-- CreateIndex
CREATE UNIQUE INDEX "Video_storagePath_key" ON "Video"("storagePath");

-- CreateIndex
CREATE INDEX "Video_driveFileId_idx" ON "Video"("driveFileId");

-- CreateIndex
CREATE UNIQUE INDEX "Video_userId_driveFileId_key" ON "Video"("userId", "driveFileId");

-- CreateIndex
CREATE INDEX "ScheduledPost_userId_idx" ON "ScheduledPost"("userId");

-- CreateIndex
CREATE INDEX "ScheduledPost_campaignId_idx" ON "ScheduledPost"("campaignId");

-- CreateIndex
CREATE INDEX "ScheduledPost_videoId_idx" ON "ScheduledPost"("videoId");

-- CreateIndex
CREATE INDEX "ScheduledPost_scheduledAt_idx" ON "ScheduledPost"("scheduledAt");

-- CreateIndex
CREATE INDEX "ScheduledPost_status_idx" ON "ScheduledPost"("status");

-- CreateIndex
CREATE INDEX "ScheduledPost_status_scheduledAt_idx" ON "ScheduledPost"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "ScheduledPost_creativePhase_idx" ON "ScheduledPost"("creativePhase");

-- CreateIndex
CREATE INDEX "ScheduledPost_referenceVideoType_referenceVideoId_idx" ON "ScheduledPost"("referenceVideoType", "referenceVideoId");

-- CreateIndex
CREATE INDEX "ScheduledPost_trendingFormatId_idx" ON "ScheduledPost"("trendingFormatId");

-- CreateIndex
CREATE INDEX "ScheduledPost_userId_creativePhase_sortOrder_idx" ON "ScheduledPost"("userId", "creativePhase", "sortOrder" DESC);

-- CreateIndex
CREATE INDEX "ScheduledPost_editedByUserId_editorState_idx" ON "ScheduledPost"("editedByUserId", "editorState");

-- CreateIndex
CREATE INDEX "PostTarget_connectedAccountId_idx" ON "PostTarget"("connectedAccountId");

-- CreateIndex
CREATE INDEX "PostTarget_autoRetryAt_idx" ON "PostTarget"("autoRetryAt");

-- CreateIndex
CREATE UNIQUE INDEX "PostTarget_scheduledPostId_connectedAccountId_key" ON "PostTarget"("scheduledPostId", "connectedAccountId");

-- CreateIndex
CREATE INDEX "PostLog_scheduledPostId_idx" ON "PostLog"("scheduledPostId");

-- CreateIndex
CREATE INDEX "EngagementSession_connectedAccountId_idx" ON "EngagementSession"("connectedAccountId");

-- CreateIndex
CREATE INDEX "EngagementSession_scheduledPostId_idx" ON "EngagementSession"("scheduledPostId");

-- CreateIndex
CREATE INDEX "EngagementAction_sessionId_idx" ON "EngagementAction"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "PlatformPost_scheduledPostTargetId_key" ON "PlatformPost"("scheduledPostTargetId");

-- CreateIndex
CREATE INDEX "PlatformPost_connectedAccountId_platform_postedAt_idx" ON "PlatformPost"("connectedAccountId", "platform", "postedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "PlatformPost_connectedAccountId_platformPostId_key" ON "PlatformPost"("connectedAccountId", "platformPostId");

-- CreateIndex
CREATE INDEX "PublicCreator_isPopular_popularNicheId_idx" ON "PublicCreator"("isPopular", "popularNicheId");

-- CreateIndex
CREATE UNIQUE INDEX "PublicCreator_platform_username_key" ON "PublicCreator"("platform", "username");

-- CreateIndex
CREATE INDEX "PublicCreatorVideo_enrichedAt_idx" ON "PublicCreatorVideo"("enrichedAt");

-- CreateIndex
CREATE INDEX "PublicCreatorVideo_unEnrichable_enrichedAt_idx" ON "PublicCreatorVideo"("unEnrichable", "enrichedAt");

-- CreateIndex
CREATE INDEX "PublicCreatorVideo_lastMetricSyncAt_idx" ON "PublicCreatorVideo"("lastMetricSyncAt");

-- CreateIndex
CREATE INDEX "PublicCreatorVideo_postedAt_idx" ON "PublicCreatorVideo"("postedAt");

-- CreateIndex
CREATE INDEX "PublicCreatorVideo_creatorId_retiredAt_postedAt_idx" ON "PublicCreatorVideo"("creatorId", "retiredAt", "postedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PublicCreatorVideo_creatorId_platformVideoId_key" ON "PublicCreatorVideo"("creatorId", "platformVideoId");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshTarget_dedupKey_key" ON "RefreshTarget"("dedupKey");

-- CreateIndex
CREATE INDEX "RefreshTarget_kind_lastRefreshedAt_idx" ON "RefreshTarget"("kind", "lastRefreshedAt");

-- CreateIndex
CREATE INDEX "RefreshTarget_publicCreatorId_idx" ON "RefreshTarget"("publicCreatorId");

-- CreateIndex
CREATE INDEX "RefreshTarget_connectedAccountId_idx" ON "RefreshTarget"("connectedAccountId");

-- CreateIndex
CREATE INDEX "RefreshTag_userId_sortOrder_idx" ON "RefreshTag"("userId", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshTag_userId_name_key" ON "RefreshTag"("userId", "name");

-- CreateIndex
CREATE INDEX "RefreshTagOnTarget_targetId_idx" ON "RefreshTagOnTarget"("targetId");

-- CreateIndex
CREATE INDEX "CampaignRefreshLink_targetId_idx" ON "CampaignRefreshLink"("targetId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignRefreshLink_campaignId_targetId_key" ON "CampaignRefreshLink"("campaignId", "targetId");

-- CreateIndex
CREATE UNIQUE INDEX "Niche_name_key" ON "Niche"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Niche_slug_key" ON "Niche"("slug");

-- CreateIndex
CREATE INDEX "Niche_sortOrder_idx" ON "Niche"("sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "TrendingFormat_clusterHash_key" ON "TrendingFormat"("clusterHash");

-- CreateIndex
CREATE INDEX "TrendingFormat_isPublished_sortOrder_idx" ON "TrendingFormat"("isPublished", "sortOrder");

-- CreateIndex
CREATE INDEX "TrendingFormat_autoGenerated_discoveredAt_idx" ON "TrendingFormat"("autoGenerated", "discoveredAt" DESC);

-- CreateIndex
CREATE INDEX "TrendingFormatNiche_nicheId_idx" ON "TrendingFormatNiche"("nicheId");

-- CreateIndex
CREATE UNIQUE INDEX "TrendingFormatNiche_formatId_nicheId_kind_key" ON "TrendingFormatNiche"("formatId", "nicheId", "kind");

-- CreateIndex
CREATE INDEX "TrendingFormatExampleVideo_formatId_sortOrder_idx" ON "TrendingFormatExampleVideo"("formatId", "sortOrder");

-- CreateIndex
CREATE INDEX "TrendVideo_nicheId_postedAt_idx" ON "TrendVideo"("nicheId", "postedAt");

-- CreateIndex
CREATE INDEX "TrendVideo_enrichedAt_idx" ON "TrendVideo"("enrichedAt");

-- CreateIndex
CREATE INDEX "TrendVideo_nicheId_format_idx" ON "TrendVideo"("nicheId", "format");

-- CreateIndex
CREATE INDEX "TrendVideo_unEnrichable_enrichedAt_idx" ON "TrendVideo"("unEnrichable", "enrichedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TrendVideo_platform_platformVideoId_key" ON "TrendVideo"("platform", "platformVideoId");

-- CreateIndex
CREATE INDEX "TrendVideoMetric_trendVideoId_capturedAt_idx" ON "TrendVideoMetric"("trendVideoId", "capturedAt");

-- CreateIndex
CREATE INDEX "TrendAskQuery_userId_createdAt_idx" ON "TrendAskQuery"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "TrendAskQuery_status_idx" ON "TrendAskQuery"("status");

-- CreateIndex
CREATE INDEX "Payment_payCycleId_idx" ON "Payment"("payCycleId");

-- CreateIndex
CREATE INDEX "Payment_brandId_idx" ON "Payment"("brandId");

-- CreateIndex
CREATE INDEX "Payment_creatorId_idx" ON "Payment"("creatorId");

-- CreateIndex
CREATE INDEX "Payment_campaignId_idx" ON "Payment"("campaignId");

-- CreateIndex
CREATE INDEX "Payment_status_createdAt_idx" ON "Payment"("status", "createdAt");

-- CreateIndex
CREATE INDEX "UnifiedVideo_userId_idx" ON "UnifiedVideo"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "UnifiedVideoLink_platformPostId_key" ON "UnifiedVideoLink"("platformPostId");

-- CreateIndex
CREATE INDEX "UnifiedVideoLink_unifiedVideoId_idx" ON "UnifiedVideoLink"("unifiedVideoId");

-- CreateIndex
CREATE UNIQUE INDEX "UnifiedVideoLink_unifiedVideoId_platformPostId_key" ON "UnifiedVideoLink"("unifiedVideoId", "platformPostId");

-- CreateIndex
CREATE UNIQUE INDEX "PlatformPostHash_platformPostId_key" ON "PlatformPostHash"("platformPostId");

-- CreateIndex
CREATE INDEX "PlatformPostHash_hashValue_idx" ON "PlatformPostHash"("hashValue");

-- CreateIndex
CREATE INDEX "MatchExclusion_userId_idx" ON "MatchExclusion"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "MatchExclusion_userId_platformPostIdA_platformPostIdB_key" ON "MatchExclusion"("userId", "platformPostIdA", "platformPostIdB");

-- CreateIndex
CREATE INDEX "DebugRequest_status_idx" ON "DebugRequest"("status");

-- CreateIndex
CREATE INDEX "DebugRequest_userId_idx" ON "DebugRequest"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignMessaging_campaignId_platform_key" ON "CampaignMessaging"("campaignId", "platform");

-- CreateIndex
CREATE INDEX "CreatorApprovalChannel_creatorUserId_idx" ON "CreatorApprovalChannel"("creatorUserId");

-- CreateIndex
CREATE UNIQUE INDEX "CreatorApprovalChannel_campaignMessagingId_creatorUserId_key" ON "CreatorApprovalChannel"("campaignMessagingId", "creatorUserId");

-- CreateIndex
CREATE INDEX "ApprovalRecord_scheduledPostId_idx" ON "ApprovalRecord"("scheduledPostId");

-- CreateIndex
CREATE UNIQUE INDEX "DriveWatchFolder_campaignId_key" ON "DriveWatchFolder"("campaignId");

-- CreateIndex
CREATE INDEX "DriveWatchFolder_userId_idx" ON "DriveWatchFolder"("userId");

-- CreateIndex
CREATE INDEX "Feedback_status_idx" ON "Feedback"("status");

-- CreateIndex
CREATE INDEX "Feedback_userId_idx" ON "Feedback"("userId");

-- CreateIndex
CREATE INDEX "BrandMembership_brandId_idx" ON "BrandMembership"("brandId");

-- CreateIndex
CREATE INDEX "BrandMembership_creatorId_idx" ON "BrandMembership"("creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "BrandMembership_brandId_creatorId_key" ON "BrandMembership"("brandId", "creatorId");

-- CreateIndex
CREATE INDEX "CreatorViewSnapshot_creatorId_idx" ON "CreatorViewSnapshot"("creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "CreatorViewSnapshot_creatorId_day_key" ON "CreatorViewSnapshot"("creatorId", "day");

-- CreateIndex
CREATE INDEX "BrandMonthlyDownloads_brandId_idx" ON "BrandMonthlyDownloads"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "BrandMonthlyDownloads_brandId_year_month_key" ON "BrandMonthlyDownloads"("brandId", "year", "month");

-- CreateIndex
CREATE INDEX "ImpersonationSession_leaderId_idx" ON "ImpersonationSession"("leaderId");

-- CreateIndex
CREATE INDEX "ImpersonationSession_creatorId_idx" ON "ImpersonationSession"("creatorId");

-- CreateIndex
CREATE INDEX "ImpersonationSession_leaderId_endedAt_idx" ON "ImpersonationSession"("leaderId", "endedAt");

-- CreateIndex
CREATE INDEX "AdminImpersonationSession_adminId_idx" ON "AdminImpersonationSession"("adminId");

-- CreateIndex
CREATE INDEX "AdminImpersonationSession_targetUserId_idx" ON "AdminImpersonationSession"("targetUserId");

-- CreateIndex
CREATE INDEX "AdminImpersonationSession_adminId_endedAt_idx" ON "AdminImpersonationSession"("adminId", "endedAt");

-- CreateIndex
CREATE INDEX "BrandTeamMember_brandId_idx" ON "BrandTeamMember"("brandId");

-- CreateIndex
CREATE INDEX "BrandTeamMember_userId_idx" ON "BrandTeamMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "BrandTeamMember_brandId_userId_key" ON "BrandTeamMember"("brandId", "userId");

-- CreateIndex
CREATE INDEX "PayCycle_campaignId_idx" ON "PayCycle"("campaignId");

-- CreateIndex
CREATE INDEX "PayCycle_brandId_idx" ON "PayCycle"("brandId");

-- CreateIndex
CREATE INDEX "PayCycle_status_idx" ON "PayCycle"("status");

-- CreateIndex
CREATE UNIQUE INDEX "PayCycle_campaignId_periodStart_key" ON "PayCycle"("campaignId", "periodStart");

-- CreateIndex
CREATE INDEX "PayCycleViewSnapshot_payCycleId_idx" ON "PayCycleViewSnapshot"("payCycleId");

-- CreateIndex
CREATE INDEX "PayCycleEntry_creatorId_idx" ON "PayCycleEntry"("creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "PayCycleEntry_payCycleId_creatorId_key" ON "PayCycleEntry"("payCycleId", "creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "ConnectedPayoutAccount_userId_key" ON "ConnectedPayoutAccount"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ConnectedPayoutAccount_stripeAccountId_key" ON "ConnectedPayoutAccount"("stripeAccountId");

-- CreateIndex
CREATE INDEX "ConnectedPayoutAccount_status_idx" ON "ConnectedPayoutAccount"("status");

-- CreateIndex
CREATE INDEX "ConnectedPayoutAccount_lastSyncedEventAt_idx" ON "ConnectedPayoutAccount"("lastSyncedEventAt");

-- CreateIndex
CREATE UNIQUE INDEX "BrandFundingSource_brandId_key" ON "BrandFundingSource"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "BrandFundingSource_stripeCustomerId_key" ON "BrandFundingSource"("stripeCustomerId");

-- CreateIndex
CREATE UNIQUE INDEX "BrandFundingSource_stripePaymentMethodId_key" ON "BrandFundingSource"("stripePaymentMethodId");

-- CreateIndex
CREATE INDEX "BrandFundingSource_status_idx" ON "BrandFundingSource"("status");

-- CreateIndex
CREATE UNIQUE INDEX "SapientScan_scanId_key" ON "SapientScan"("scanId");

-- CreateIndex
CREATE INDEX "SapientScan_userId_createdAt_idx" ON "SapientScan"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "SapientScan_status_idx" ON "SapientScan"("status");

-- CreateIndex
CREATE UNIQUE INDEX "PayCycleFunding_payCycleId_key" ON "PayCycleFunding"("payCycleId");

-- CreateIndex
CREATE UNIQUE INDEX "PayCycleFunding_stripePaymentIntentId_key" ON "PayCycleFunding"("stripePaymentIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "PayCycleFunding_idempotencyKey_key" ON "PayCycleFunding"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PayCycleFunding_brandId_idx" ON "PayCycleFunding"("brandId");

-- CreateIndex
CREATE INDEX "PayCycleFunding_status_idx" ON "PayCycleFunding"("status");

-- CreateIndex
CREATE INDEX "PayCycleFunding_availableAt_idx" ON "PayCycleFunding"("availableAt");

-- CreateIndex
CREATE UNIQUE INDEX "PayoutTransfer_idempotencyKey_key" ON "PayoutTransfer"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "PayoutTransfer_stripeTransferId_key" ON "PayoutTransfer"("stripeTransferId");

-- CreateIndex
CREATE INDEX "PayoutTransfer_payCycleFundingId_idx" ON "PayoutTransfer"("payCycleFundingId");

-- CreateIndex
CREATE INDEX "PayoutTransfer_userId_idx" ON "PayoutTransfer"("userId");

-- CreateIndex
CREATE INDEX "PayoutTransfer_transferStatus_idx" ON "PayoutTransfer"("transferStatus");

-- CreateIndex
CREATE INDEX "PayoutTransfer_payoutStatus_idx" ON "PayoutTransfer"("payoutStatus");

-- CreateIndex
CREATE INDEX "PayoutTransfer_stripePayoutId_idx" ON "PayoutTransfer"("stripePayoutId");

-- CreateIndex
CREATE UNIQUE INDEX "PayoutTransfer_payCycleId_userId_key" ON "PayoutTransfer"("payCycleId", "userId");

-- CreateIndex
CREATE INDEX "CreatorPaymentOverride_creatorId_idx" ON "CreatorPaymentOverride"("creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "CreatorPaymentOverride_campaignId_creatorId_key" ON "CreatorPaymentOverride"("campaignId", "creatorId");

-- CreateIndex
CREATE INDEX "SponsoredCampaignClick_campaignId_userId_idx" ON "SponsoredCampaignClick"("campaignId", "userId");

-- CreateIndex
CREATE INDEX "SponsoredCampaignClick_userId_clickedAt_idx" ON "SponsoredCampaignClick"("userId", "clickedAt");

-- CreateIndex
CREATE INDEX "CampaignDocument_campaignId_idx" ON "CampaignDocument"("campaignId");

-- CreateIndex
CREATE INDEX "CampaignDocument_uploadedBy_idx" ON "CampaignDocument"("uploadedBy");

-- CreateIndex
CREATE INDEX "PostComment_scheduledPostId_idx" ON "PostComment"("scheduledPostId");

-- CreateIndex
CREATE INDEX "PostComment_authorId_idx" ON "PostComment"("authorId");

-- CreateIndex
CREATE UNIQUE INDEX "BrandInvite_token_key" ON "BrandInvite"("token");

-- CreateIndex
CREATE INDEX "BrandInvite_brandId_idx" ON "BrandInvite"("brandId");

-- CreateIndex
CREATE INDEX "BrandInvite_campaignId_idx" ON "BrandInvite"("campaignId");

-- CreateIndex
CREATE INDEX "BrandInvite_email_idx" ON "BrandInvite"("email");

-- CreateIndex
CREATE INDEX "BrandInvite_status_idx" ON "BrandInvite"("status");

-- CreateIndex
CREATE INDEX "BrandInvite_status_expiresAt_idx" ON "BrandInvite"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "TeamInvite_token_key" ON "TeamInvite"("token");

-- CreateIndex
CREATE INDEX "TeamInvite_brandId_idx" ON "TeamInvite"("brandId");

-- CreateIndex
CREATE INDEX "TeamInvite_token_idx" ON "TeamInvite"("token");

-- CreateIndex
CREATE INDEX "TeamInvite_brandId_role_idx" ON "TeamInvite"("brandId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");

-- CreateIndex
CREATE INDEX "Notification_userId_read_idx" ON "Notification"("userId", "read");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EnrichmentBatchRun_date_key" ON "EnrichmentBatchRun"("date");

-- CreateIndex
CREATE INDEX "EnrichmentBatchRun_formatDiscoveryTriggered_startedAt_idx" ON "EnrichmentBatchRun"("formatDiscoveryTriggered", "startedAt");

-- CreateIndex
CREATE INDEX "PaymentIntegration_brandId_idx" ON "PaymentIntegration"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentIntegration_brandId_provider_key" ON "PaymentIntegration"("brandId", "provider");

-- CreateIndex
CREATE INDEX "CreatorPayoutInfo_creatorId_idx" ON "CreatorPayoutInfo"("creatorId");

-- CreateIndex
CREATE INDEX "CreatorPayoutInfo_brandId_idx" ON "CreatorPayoutInfo"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "CreatorPayoutInfo_creatorId_brandId_key" ON "CreatorPayoutInfo"("creatorId", "brandId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentTransaction_paymentId_key" ON "PaymentTransaction"("paymentId");

-- CreateIndex
CREATE INDEX "PaymentTransaction_provider_providerPayoutId_idx" ON "PaymentTransaction"("provider", "providerPayoutId");

-- CreateIndex
CREATE UNIQUE INDEX "Portfolio_slug_key" ON "Portfolio"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Portfolio_subdomain_key" ON "Portfolio"("subdomain");

-- CreateIndex
CREATE UNIQUE INDEX "Portfolio_customDomain_key" ON "Portfolio"("customDomain");

-- CreateIndex
CREATE UNIQUE INDEX "Portfolio_stripeCheckoutSessionId_key" ON "Portfolio"("stripeCheckoutSessionId");

-- CreateIndex
CREATE UNIQUE INDEX "Portfolio_stripePaymentIntentId_key" ON "Portfolio"("stripePaymentIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "Portfolio_publicId_key" ON "Portfolio"("publicId");

-- CreateIndex
CREATE INDEX "Portfolio_status_idx" ON "Portfolio"("status");

-- CreateIndex
CREATE INDEX "Portfolio_email_idx" ON "Portfolio"("email");

-- CreateIndex
CREATE INDEX "Portfolio_trialEndsAt_idx" ON "Portfolio"("trialEndsAt");

-- CreateIndex
CREATE INDEX "Portfolio_purgeAfter_idx" ON "Portfolio"("purgeAfter");

-- CreateIndex
CREATE INDEX "Portfolio_status_trialEndsAt_idx" ON "Portfolio"("status", "trialEndsAt");

-- CreateIndex
CREATE INDEX "Portfolio_userId_idx" ON "Portfolio"("userId");

-- CreateIndex
CREATE INDEX "Portfolio_marketplaceListed_idx" ON "Portfolio"("marketplaceListed");

-- CreateIndex
CREATE UNIQUE INDEX "PortfolioAsset_storagePath_key" ON "PortfolioAsset"("storagePath");

-- CreateIndex
CREATE INDEX "PortfolioAsset_portfolioId_idx" ON "PortfolioAsset"("portfolioId");

-- CreateIndex
CREATE UNIQUE INDEX "PortfolioBrand_name_key" ON "PortfolioBrand"("name");

-- CreateIndex
CREATE UNIQUE INDEX "PortfolioBrand_slug_key" ON "PortfolioBrand"("slug");

-- CreateIndex
CREATE INDEX "PortfolioBrand_active_idx" ON "PortfolioBrand"("active");

-- CreateIndex
CREATE INDEX "PortfolioBrand_source_status_idx" ON "PortfolioBrand"("source", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PortfolioMagicLink_tokenHash_key" ON "PortfolioMagicLink"("tokenHash");

-- CreateIndex
CREATE INDEX "PortfolioMagicLink_portfolioId_idx" ON "PortfolioMagicLink"("portfolioId");

-- CreateIndex
CREATE INDEX "PortfolioMagicLink_email_idx" ON "PortfolioMagicLink"("email");

-- CreateIndex
CREATE INDEX "PortfolioJob_portfolioId_idx" ON "PortfolioJob"("portfolioId");

-- CreateIndex
CREATE INDEX "PortfolioJob_status_idx" ON "PortfolioJob"("status");

-- CreateIndex
CREATE INDEX "PortfolioJob_status_createdAt_idx" ON "PortfolioJob"("status", "createdAt");

-- CreateIndex
CREATE INDEX "PortfolioJobLog_portfolioJobId_idx" ON "PortfolioJobLog"("portfolioJobId");

-- CreateIndex
CREATE INDEX "PortfolioJobLog_timestamp_idx" ON "PortfolioJobLog"("timestamp");

-- CreateIndex
CREATE INDEX "PortfolioJobLog_portfolioJobId_timestamp_idx" ON "PortfolioJobLog"("portfolioJobId", "timestamp");

-- CreateIndex
CREATE INDEX "CreatorInquiry_creatorId_status_createdAt_idx" ON "CreatorInquiry"("creatorId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "CreatorInquiry_portfolioId_idx" ON "CreatorInquiry"("portfolioId");

-- CreateIndex
CREATE INDEX "SavedCreator_brandId_createdAt_idx" ON "SavedCreator"("brandId", "createdAt");

-- CreateIndex
CREATE INDEX "SavedCreator_creatorId_idx" ON "SavedCreator"("creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "SavedCreator_brandId_creatorId_key" ON "SavedCreator"("brandId", "creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "SystemAlert_fingerprint_key" ON "SystemAlert"("fingerprint");

-- CreateIndex
CREATE INDEX "SystemAlert_severity_lastSeenAt_idx" ON "SystemAlert"("severity", "lastSeenAt" DESC);

-- CreateIndex
CREATE INDEX "SystemAlert_resolvedAt_severity_idx" ON "SystemAlert"("resolvedAt", "severity");

-- CreateIndex
CREATE INDEX "SystemAlert_entityType_entityId_idx" ON "SystemAlert"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "SystemAlert_source_code_idx" ON "SystemAlert"("source", "code");

-- CreateIndex
CREATE INDEX "SystemAlert_message_trgm_idx" ON "SystemAlert" USING GIN ("message" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "AlertRollup_source_hourBucket_idx" ON "AlertRollup"("source", "hourBucket");

-- CreateIndex
CREATE INDEX "AlertRollup_hourBucket_idx" ON "AlertRollup"("hourBucket");

-- CreateIndex
CREATE UNIQUE INDEX "AlertRollup_hourBucket_fingerprint_key" ON "AlertRollup"("hourBucket", "fingerprint");

-- CreateIndex
CREATE INDEX "UsageSnapshot_provider_day_idx" ON "UsageSnapshot"("provider", "day");

-- CreateIndex
CREATE INDEX "UsageSnapshot_capturedAt_idx" ON "UsageSnapshot"("capturedAt");

-- CreateIndex
CREATE UNIQUE INDEX "UsageSnapshot_day_provider_metric_key" ON "UsageSnapshot"("day", "provider", "metric");

-- CreateIndex
CREATE UNIQUE INDEX "StripeEvent_stripeEventId_key" ON "StripeEvent"("stripeEventId");

-- CreateIndex
CREATE INDEX "StripeEvent_type_receivedAt_idx" ON "StripeEvent"("type", "receivedAt" DESC);

-- CreateIndex
CREATE INDEX "StripeEvent_processedAt_idx" ON "StripeEvent"("processedAt");

-- CreateIndex
CREATE UNIQUE INDEX "StripeEventLedger_stripeEventId_key" ON "StripeEventLedger"("stripeEventId");

-- CreateIndex
CREATE INDEX "StripeEventLedger_type_processedAt_idx" ON "StripeEventLedger"("type", "processedAt");

-- CreateIndex
CREATE INDEX "StripeEventLedger_processedAt_idx" ON "StripeEventLedger"("processedAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailOutbox_messageKey_key" ON "EmailOutbox"("messageKey");

-- CreateIndex
CREATE INDEX "EmailOutbox_status_createdAt_idx" ON "EmailOutbox"("status", "createdAt");

-- CreateIndex
CREATE INDEX "EmailOutbox_to_idx" ON "EmailOutbox"("to");

-- CreateIndex
CREATE INDEX "EmailOutbox_providerMessageId_idx" ON "EmailOutbox"("providerMessageId");

-- CreateIndex
CREATE INDEX "CreatorTrendAlert_brandId_dismissedAt_readAt_idx" ON "CreatorTrendAlert"("brandId", "dismissedAt", "readAt");

-- CreateIndex
CREATE INDEX "CreatorTrendAlert_brandId_lastTriggeredAt_idx" ON "CreatorTrendAlert"("brandId", "lastTriggeredAt" DESC);

-- CreateIndex
CREATE INDEX "CreatorTrendAlert_creatorId_idx" ON "CreatorTrendAlert"("creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "CreatorTrendAlert_brandId_creatorId_alertType_period_key" ON "CreatorTrendAlert"("brandId", "creatorId", "alertType", "period");

-- CreateIndex
CREATE INDEX "EditorTrendAlert_brandId_dismissedAt_readAt_idx" ON "EditorTrendAlert"("brandId", "dismissedAt", "readAt");

-- CreateIndex
CREATE INDEX "EditorTrendAlert_brandId_lastTriggeredAt_idx" ON "EditorTrendAlert"("brandId", "lastTriggeredAt" DESC);

-- CreateIndex
CREATE INDEX "EditorTrendAlert_editorId_idx" ON "EditorTrendAlert"("editorId");

-- CreateIndex
CREATE UNIQUE INDEX "EditorTrendAlert_brandId_editorId_alertType_period_key" ON "EditorTrendAlert"("brandId", "editorId", "alertType", "period");

-- CreateIndex
CREATE INDEX "VaTrendAlert_brandId_dismissedAt_readAt_idx" ON "VaTrendAlert"("brandId", "dismissedAt", "readAt");

-- CreateIndex
CREATE INDEX "VaTrendAlert_brandId_lastTriggeredAt_idx" ON "VaTrendAlert"("brandId", "lastTriggeredAt" DESC);

-- CreateIndex
CREATE INDEX "VaTrendAlert_vaId_idx" ON "VaTrendAlert"("vaId");

-- CreateIndex
CREATE UNIQUE INDEX "VaTrendAlert_brandId_vaId_alertType_period_key" ON "VaTrendAlert"("brandId", "vaId", "alertType", "period");

-- CreateIndex
CREATE INDEX "CampaignTrendAlert_brandId_dismissedAt_readAt_idx" ON "CampaignTrendAlert"("brandId", "dismissedAt", "readAt");

-- CreateIndex
CREATE INDEX "CampaignTrendAlert_brandId_lastTriggeredAt_idx" ON "CampaignTrendAlert"("brandId", "lastTriggeredAt" DESC);

-- CreateIndex
CREATE INDEX "CampaignTrendAlert_campaignId_idx" ON "CampaignTrendAlert"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignTrendAlert_brandId_campaignId_alertType_period_key" ON "CampaignTrendAlert"("brandId", "campaignId", "alertType", "period");

-- CreateIndex
CREATE INDEX "Course_brandId_idx" ON "Course"("brandId");

-- CreateIndex
CREATE INDEX "CourseModule_courseId_idx" ON "CourseModule"("courseId");

-- CreateIndex
CREATE INDEX "Lesson_moduleId_idx" ON "Lesson"("moduleId");

-- CreateIndex
CREATE INDEX "LessonProgress_userId_idx" ON "LessonProgress"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "LessonProgress_lessonId_userId_key" ON "LessonProgress"("lessonId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Roadmap_brandId_key" ON "Roadmap"("brandId");

-- CreateIndex
CREATE INDEX "RoadmapWeek_roadmapId_idx" ON "RoadmapWeek"("roadmapId");

-- CreateIndex
CREATE UNIQUE INDEX "RoadmapWeek_roadmapId_weekNumber_key" ON "RoadmapWeek"("roadmapId", "weekNumber");

-- CreateIndex
CREATE INDEX "RoadmapStep_roadmapId_idx" ON "RoadmapStep"("roadmapId");

-- CreateIndex
CREATE INDEX "RoadmapStep_lessonId_idx" ON "RoadmapStep"("lessonId");

-- CreateIndex
CREATE INDEX "RoadmapStep_moduleId_idx" ON "RoadmapStep"("moduleId");

-- CreateIndex
CREATE INDEX "RoadmapStepField_stepId_idx" ON "RoadmapStepField"("stepId");

-- CreateIndex
CREATE INDEX "RoadmapStepFieldResponse_userId_idx" ON "RoadmapStepFieldResponse"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "RoadmapStepFieldResponse_fieldId_userId_key" ON "RoadmapStepFieldResponse"("fieldId", "userId");

-- CreateIndex
CREATE INDEX "RoadmapStepProgress_userId_idx" ON "RoadmapStepProgress"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "RoadmapStepProgress_stepId_userId_key" ON "RoadmapStepProgress"("stepId", "userId");

-- CreateIndex
CREATE INDEX "CreatorTodo_brandId_creatorId_idx" ON "CreatorTodo"("brandId", "creatorId");

-- CreateIndex
CREATE INDEX "CreatorTodo_creatorId_idx" ON "CreatorTodo"("creatorId");

-- CreateIndex
CREATE INDEX "CreatorTodo_dueDate_idx" ON "CreatorTodo"("dueDate");

-- CreateIndex
CREATE INDEX "SelfTodo_creatorId_idx" ON "SelfTodo"("creatorId");

-- CreateIndex
CREATE INDEX "SelfTodo_dueDate_idx" ON "SelfTodo"("dueDate");

-- CreateIndex
CREATE INDEX "WeeklyGoal_creatorId_idx" ON "WeeklyGoal"("creatorId");

-- CreateIndex
CREATE INDEX "WeeklyGoal_creatorId_weekStartDate_idx" ON "WeeklyGoal"("creatorId", "weekStartDate");

-- CreateIndex
CREATE INDEX "WeeklyGoal_brandId_creatorId_idx" ON "WeeklyGoal"("brandId", "creatorId");

-- CreateIndex
CREATE INDEX "WeeklyGoal_brandId_creatorId_weekStartDate_idx" ON "WeeklyGoal"("brandId", "creatorId", "weekStartDate");

-- CreateIndex
CREATE INDEX "WeeklyGoal_dueDate_idx" ON "WeeklyGoal"("dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "UltraApplication_userId_key" ON "UltraApplication"("userId");

-- CreateIndex
CREATE INDEX "UltraApplication_status_appliedAt_idx" ON "UltraApplication"("status", "appliedAt");

-- CreateIndex
CREATE UNIQUE INDEX "VaAssignment_creatorUserId_key" ON "VaAssignment"("creatorUserId");

-- CreateIndex
CREATE INDEX "VaAssignment_vaUserId_idx" ON "VaAssignment"("vaUserId");

-- CreateIndex
CREATE UNIQUE INDEX "VaProfile_vaUserId_key" ON "VaProfile"("vaUserId");

-- CreateIndex
CREATE INDEX "VaWarmupTask_vaUserId_windowStart_idx" ON "VaWarmupTask"("vaUserId", "windowStart");

-- CreateIndex
CREATE INDEX "VaWarmupTask_status_windowEnd_idx" ON "VaWarmupTask"("status", "windowEnd");

-- CreateIndex
CREATE UNIQUE INDEX "VaWarmupTask_scheduledPostId_kind_key" ON "VaWarmupTask"("scheduledPostId", "kind");

-- CreateIndex
CREATE INDEX "WarmupTask_vaUserId_day_idx" ON "WarmupTask"("vaUserId", "day");

-- CreateIndex
CREATE INDEX "WarmupTask_creatorUserId_idx" ON "WarmupTask"("creatorUserId");

-- CreateIndex
CREATE UNIQUE INDEX "WarmupTask_connectedAccountId_day_key" ON "WarmupTask"("connectedAccountId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "WarmupEntitlement_brandId_key" ON "WarmupEntitlement"("brandId");

-- CreateIndex
CREATE INDEX "WarmupEntitlement_active_idx" ON "WarmupEntitlement"("active");

-- CreateIndex
CREATE UNIQUE INDEX "VaInvite_token_key" ON "VaInvite"("token");

-- CreateIndex
CREATE UNIQUE INDEX "VaInvite_tokenHash_key" ON "VaInvite"("tokenHash");

-- CreateIndex
CREATE INDEX "VaInvite_creatorUserId_idx" ON "VaInvite"("creatorUserId");

-- CreateIndex
CREATE INDEX "EditorAssignment_brandId_idx" ON "EditorAssignment"("brandId");

-- CreateIndex
CREATE INDEX "EditorAssignment_editorUserId_idx" ON "EditorAssignment"("editorUserId");

-- CreateIndex
CREATE INDEX "EditorAssignment_creatorUserId_idx" ON "EditorAssignment"("creatorUserId");

-- CreateIndex
CREATE UNIQUE INDEX "EditorAssignment_editorUserId_creatorUserId_key" ON "EditorAssignment"("editorUserId", "creatorUserId");

-- CreateIndex
CREATE UNIQUE INDEX "EditTask_scheduledPostId_key" ON "EditTask"("scheduledPostId");

-- CreateIndex
CREATE INDEX "EditTask_brandId_status_idx" ON "EditTask"("brandId", "status");

-- CreateIndex
CREATE INDEX "EditTask_editorUserId_status_idx" ON "EditTask"("editorUserId", "status");

-- CreateIndex
CREATE INDEX "EditTask_status_idx" ON "EditTask"("status");

-- CreateIndex
CREATE INDEX "EditTask_status_claimedAt_idx" ON "EditTask"("status", "claimedAt");

-- CreateIndex
CREATE INDEX "EditBreak_scheduledPostId_idx" ON "EditBreak"("scheduledPostId");

-- CreateIndex
CREATE INDEX "EditBreak_scheduledPostId_endedAt_idx" ON "EditBreak"("scheduledPostId", "endedAt");

-- CreateIndex
CREATE INDEX "EditBreak_editorUserId_idx" ON "EditBreak"("editorUserId");

-- CreateIndex
CREATE INDEX "PostRevisionEvent_brandId_createdAt_idx" ON "PostRevisionEvent"("brandId", "createdAt");

-- CreateIndex
CREATE INDEX "PostRevisionEvent_scheduledPostId_createdAt_idx" ON "PostRevisionEvent"("scheduledPostId", "createdAt");

-- CreateIndex
CREATE INDEX "UltraLead_createdAt_idx" ON "UltraLead"("createdAt");

-- CreateIndex
CREATE INDEX "UltraLead_qualified_idx" ON "UltraLead"("qualified");

-- CreateIndex
CREATE UNIQUE INDEX "UltraWaitlist_email_key" ON "UltraWaitlist"("email");

-- CreateIndex
CREATE INDEX "UltraWaitlist_userId_idx" ON "UltraWaitlist"("userId");

-- CreateIndex
CREATE INDEX "UltraWaitlist_createdAt_idx" ON "UltraWaitlist"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CreatorReferralCode_userId_key" ON "CreatorReferralCode"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CreatorReferralCode_code_key" ON "CreatorReferralCode"("code");

-- CreateIndex
CREATE INDEX "CreatorReferralCode_code_idx" ON "CreatorReferralCode"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralAttribution_referredUserId_key" ON "ReferralAttribution"("referredUserId");

-- CreateIndex
CREATE INDEX "ReferralAttribution_referrerId_status_idx" ON "ReferralAttribution"("referrerId", "status");

-- CreateIndex
CREATE INDEX "ReferralAttribution_status_convertedAt_idx" ON "ReferralAttribution"("status", "convertedAt");

-- CreateIndex
CREATE INDEX "ReferralAttribution_referralCodeId_idx" ON "ReferralAttribution"("referralCodeId");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralCommission_attributionId_key" ON "ReferralCommission"("attributionId");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralCommission_idempotencyKey_key" ON "ReferralCommission"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ReferralCommission_referrerId_status_idx" ON "ReferralCommission"("referrerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralWithdrawal_stripeTransferId_key" ON "ReferralWithdrawal"("stripeTransferId");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralWithdrawal_idempotencyKey_key" ON "ReferralWithdrawal"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ReferralWithdrawal_userId_status_idx" ON "ReferralWithdrawal"("userId", "status");

-- CreateIndex
CREATE INDEX "ReferralWithdrawal_createdAt_idx" ON "ReferralWithdrawal"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_invoiceNumber_key" ON "Invoice"("invoiceNumber");

-- CreateIndex
CREATE INDEX "Invoice_brandId_idx" ON "Invoice"("brandId");

-- CreateIndex
CREATE INDEX "Invoice_status_idx" ON "Invoice"("status");

-- CreateIndex
CREATE INDEX "Invoice_invoiceDate_idx" ON "Invoice"("invoiceDate");

-- CreateIndex
CREATE INDEX "InvoiceLineItem_invoiceId_idx" ON "InvoiceLineItem"("invoiceId");

-- CreateIndex
CREATE INDEX "CommunityOpportunity_communityId_status_createdAt_id_idx" ON "CommunityOpportunity"("communityId", "status", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "CommunityOpportunity_communityId_createdAt_id_idx" ON "CommunityOpportunity"("communityId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "CommunityOpportunity_communityId_status_deadline_idx" ON "CommunityOpportunity"("communityId", "status", "deadline");

-- CreateIndex
CREATE INDEX "CommunityOpportunity_comm_poster_status_recent_idx" ON "CommunityOpportunity"("communityId", "postedByUserId", "status", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "CommunityOpportunity_postedByUserId_idx" ON "CommunityOpportunity"("postedByUserId");

-- CreateIndex
CREATE INDEX "CommunityOpportunity_niches_gin" ON "CommunityOpportunity" USING GIN ("niches");

-- CreateIndex
CREATE INDEX "CommunityOpportunity_title_trgm" ON "CommunityOpportunity" USING GIN ("title" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "CommunityOpportunity_id_communityId_key" ON "CommunityOpportunity"("id", "communityId");

-- CreateIndex
CREATE INDEX "CommunityOpportunityApplication_opportunityId_createdAt_id_idx" ON "CommunityOpportunityApplication"("opportunityId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "CommunityOpportunityApplication_opp_status_recent_idx" ON "CommunityOpportunityApplication"("opportunityId", "status", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "CommunityOpportunityApplication_comm_applicant_idx" ON "CommunityOpportunityApplication"("communityId", "applicantId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "CommunityOpportunityApplication_applicantId_idx" ON "CommunityOpportunityApplication"("applicantId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityOpportunityApplication_opportunityId_applicantId_key" ON "CommunityOpportunityApplication"("opportunityId", "applicantId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrustedDevice" ADD CONSTRAINT "TrustedDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_nicheId_fkey" FOREIGN KEY ("nicheId") REFERENCES "Niche"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConnectedAccount" ADD CONSTRAINT "ConnectedAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConnectedAccount" ADD CONSTRAINT "ConnectedAccount_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Video" ADD CONSTRAINT "Video_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledPost" ADD CONSTRAINT "ScheduledPost_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledPost" ADD CONSTRAINT "ScheduledPost_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledPost" ADD CONSTRAINT "ScheduledPost_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostTarget" ADD CONSTRAINT "PostTarget_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostTarget" ADD CONSTRAINT "PostTarget_connectedAccountId_fkey" FOREIGN KEY ("connectedAccountId") REFERENCES "ConnectedAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostLog" ADD CONSTRAINT "PostLog_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EngagementSession" ADD CONSTRAINT "EngagementSession_connectedAccountId_fkey" FOREIGN KEY ("connectedAccountId") REFERENCES "ConnectedAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EngagementSession" ADD CONSTRAINT "EngagementSession_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EngagementAction" ADD CONSTRAINT "EngagementAction_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "EngagementSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformPost" ADD CONSTRAINT "PlatformPost_connectedAccountId_fkey" FOREIGN KEY ("connectedAccountId") REFERENCES "ConnectedAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformPost" ADD CONSTRAINT "PlatformPost_scheduledPostTargetId_fkey" FOREIGN KEY ("scheduledPostTargetId") REFERENCES "PostTarget"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicCreator" ADD CONSTRAINT "PublicCreator_popularNicheId_fkey" FOREIGN KEY ("popularNicheId") REFERENCES "Niche"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicCreatorVideo" ADD CONSTRAINT "PublicCreatorVideo_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "PublicCreator"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshTarget" ADD CONSTRAINT "RefreshTarget_publicCreatorId_fkey" FOREIGN KEY ("publicCreatorId") REFERENCES "PublicCreator"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshTarget" ADD CONSTRAINT "RefreshTarget_connectedAccountId_fkey" FOREIGN KEY ("connectedAccountId") REFERENCES "ConnectedAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshTag" ADD CONSTRAINT "RefreshTag_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshTagOnTarget" ADD CONSTRAINT "RefreshTagOnTarget_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "RefreshTag"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshTagOnTarget" ADD CONSTRAINT "RefreshTagOnTarget_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "RefreshTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignRefreshLink" ADD CONSTRAINT "CampaignRefreshLink_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignRefreshLink" ADD CONSTRAINT "CampaignRefreshLink_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "RefreshTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrendingFormatNiche" ADD CONSTRAINT "TrendingFormatNiche_formatId_fkey" FOREIGN KEY ("formatId") REFERENCES "TrendingFormat"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrendingFormatNiche" ADD CONSTRAINT "TrendingFormatNiche_nicheId_fkey" FOREIGN KEY ("nicheId") REFERENCES "Niche"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrendingFormatExampleVideo" ADD CONSTRAINT "TrendingFormatExampleVideo_formatId_fkey" FOREIGN KEY ("formatId") REFERENCES "TrendingFormat"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrendVideo" ADD CONSTRAINT "TrendVideo_nicheId_fkey" FOREIGN KEY ("nicheId") REFERENCES "Niche"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrendVideoMetric" ADD CONSTRAINT "TrendVideoMetric_trendVideoId_fkey" FOREIGN KEY ("trendVideoId") REFERENCES "TrendVideo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrendAskQuery" ADD CONSTRAINT "TrendAskQuery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_payCycleId_fkey" FOREIGN KEY ("payCycleId") REFERENCES "PayCycle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnifiedVideo" ADD CONSTRAINT "UnifiedVideo_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnifiedVideo" ADD CONSTRAINT "UnifiedVideo_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnifiedVideoLink" ADD CONSTRAINT "UnifiedVideoLink_unifiedVideoId_fkey" FOREIGN KEY ("unifiedVideoId") REFERENCES "UnifiedVideo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnifiedVideoLink" ADD CONSTRAINT "UnifiedVideoLink_platformPostId_fkey" FOREIGN KEY ("platformPostId") REFERENCES "PlatformPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformPostHash" ADD CONSTRAINT "PlatformPostHash_platformPostId_fkey" FOREIGN KEY ("platformPostId") REFERENCES "PlatformPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchExclusion" ADD CONSTRAINT "MatchExclusion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DebugRequest" ADD CONSTRAINT "DebugRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignMessaging" ADD CONSTRAINT "CampaignMessaging_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorApprovalChannel" ADD CONSTRAINT "CreatorApprovalChannel_campaignMessagingId_fkey" FOREIGN KEY ("campaignMessagingId") REFERENCES "CampaignMessaging"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorApprovalChannel" ADD CONSTRAINT "CreatorApprovalChannel_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalRecord" ADD CONSTRAINT "ApprovalRecord_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriveWatchFolder" ADD CONSTRAINT "DriveWatchFolder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriveWatchFolder" ADD CONSTRAINT "DriveWatchFolder_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandMembership" ADD CONSTRAINT "BrandMembership_preferredEditorUserId_fkey" FOREIGN KEY ("preferredEditorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandMembership" ADD CONSTRAINT "BrandMembership_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandMembership" ADD CONSTRAINT "BrandMembership_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorViewSnapshot" ADD CONSTRAINT "CreatorViewSnapshot_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandMonthlyDownloads" ADD CONSTRAINT "BrandMonthlyDownloads_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImpersonationSession" ADD CONSTRAINT "ImpersonationSession_leaderId_fkey" FOREIGN KEY ("leaderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImpersonationSession" ADD CONSTRAINT "ImpersonationSession_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminImpersonationSession" ADD CONSTRAINT "AdminImpersonationSession_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminImpersonationSession" ADD CONSTRAINT "AdminImpersonationSession_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandTeamMember" ADD CONSTRAINT "BrandTeamMember_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandTeamMember" ADD CONSTRAINT "BrandTeamMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayCycle" ADD CONSTRAINT "PayCycle_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayCycle" ADD CONSTRAINT "PayCycle_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayCycleViewSnapshot" ADD CONSTRAINT "PayCycleViewSnapshot_payCycleId_fkey" FOREIGN KEY ("payCycleId") REFERENCES "PayCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayCycleEntry" ADD CONSTRAINT "PayCycleEntry_payCycleId_fkey" FOREIGN KEY ("payCycleId") REFERENCES "PayCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayCycleEntry" ADD CONSTRAINT "PayCycleEntry_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConnectedPayoutAccount" ADD CONSTRAINT "ConnectedPayoutAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandFundingSource" ADD CONSTRAINT "BrandFundingSource_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SapientScan" ADD CONSTRAINT "SapientScan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayCycleFunding" ADD CONSTRAINT "PayCycleFunding_payCycleId_fkey" FOREIGN KEY ("payCycleId") REFERENCES "PayCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayCycleFunding" ADD CONSTRAINT "PayCycleFunding_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayoutTransfer" ADD CONSTRAINT "PayoutTransfer_payCycleFundingId_fkey" FOREIGN KEY ("payCycleFundingId") REFERENCES "PayCycleFunding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayoutTransfer" ADD CONSTRAINT "PayoutTransfer_payCycleId_fkey" FOREIGN KEY ("payCycleId") REFERENCES "PayCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayoutTransfer" ADD CONSTRAINT "PayoutTransfer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorPaymentOverride" ADD CONSTRAINT "CreatorPaymentOverride_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorPaymentOverride" ADD CONSTRAINT "CreatorPaymentOverride_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SponsoredCampaignClick" ADD CONSTRAINT "SponsoredCampaignClick_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SponsoredCampaignClick" ADD CONSTRAINT "SponsoredCampaignClick_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignDocument" ADD CONSTRAINT "CampaignDocument_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostComment" ADD CONSTRAINT "PostComment_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostComment" ADD CONSTRAINT "PostComment_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandInvite" ADD CONSTRAINT "BrandInvite_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandInvite" ADD CONSTRAINT "BrandInvite_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvite" ADD CONSTRAINT "TeamInvite_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentIntegration" ADD CONSTRAINT "PaymentIntegration_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorPayoutInfo" ADD CONSTRAINT "CreatorPayoutInfo_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorPayoutInfo" ADD CONSTRAINT "CreatorPayoutInfo_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Portfolio" ADD CONSTRAINT "Portfolio_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortfolioAsset" ADD CONSTRAINT "PortfolioAsset_portfolioId_fkey" FOREIGN KEY ("portfolioId") REFERENCES "Portfolio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortfolioMagicLink" ADD CONSTRAINT "PortfolioMagicLink_portfolioId_fkey" FOREIGN KEY ("portfolioId") REFERENCES "Portfolio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortfolioJob" ADD CONSTRAINT "PortfolioJob_portfolioId_fkey" FOREIGN KEY ("portfolioId") REFERENCES "Portfolio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortfolioJobLog" ADD CONSTRAINT "PortfolioJobLog_portfolioJobId_fkey" FOREIGN KEY ("portfolioJobId") REFERENCES "PortfolioJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorInquiry" ADD CONSTRAINT "CreatorInquiry_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorInquiry" ADD CONSTRAINT "CreatorInquiry_portfolioId_fkey" FOREIGN KEY ("portfolioId") REFERENCES "Portfolio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedCreator" ADD CONSTRAINT "SavedCreator_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedCreator" ADD CONSTRAINT "SavedCreator_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorTrendAlert" ADD CONSTRAINT "CreatorTrendAlert_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorTrendAlert" ADD CONSTRAINT "CreatorTrendAlert_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditorTrendAlert" ADD CONSTRAINT "EditorTrendAlert_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditorTrendAlert" ADD CONSTRAINT "EditorTrendAlert_editorId_fkey" FOREIGN KEY ("editorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VaTrendAlert" ADD CONSTRAINT "VaTrendAlert_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VaTrendAlert" ADD CONSTRAINT "VaTrendAlert_vaId_fkey" FOREIGN KEY ("vaId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignTrendAlert" ADD CONSTRAINT "CampaignTrendAlert_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignTrendAlert" ADD CONSTRAINT "CampaignTrendAlert_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseModule" ADD CONSTRAINT "CourseModule_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lesson" ADD CONSTRAINT "Lesson_moduleId_fkey" FOREIGN KEY ("moduleId") REFERENCES "CourseModule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonProgress" ADD CONSTRAINT "LessonProgress_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoadmapWeek" ADD CONSTRAINT "RoadmapWeek_roadmapId_fkey" FOREIGN KEY ("roadmapId") REFERENCES "Roadmap"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoadmapStep" ADD CONSTRAINT "RoadmapStep_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoadmapStep" ADD CONSTRAINT "RoadmapStep_moduleId_fkey" FOREIGN KEY ("moduleId") REFERENCES "CourseModule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoadmapStep" ADD CONSTRAINT "RoadmapStep_roadmapId_fkey" FOREIGN KEY ("roadmapId") REFERENCES "Roadmap"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoadmapStepField" ADD CONSTRAINT "RoadmapStepField_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "RoadmapStep"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoadmapStepFieldResponse" ADD CONSTRAINT "RoadmapStepFieldResponse_fieldId_fkey" FOREIGN KEY ("fieldId") REFERENCES "RoadmapStepField"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoadmapStepProgress" ADD CONSTRAINT "RoadmapStepProgress_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "RoadmapStep"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorTodo" ADD CONSTRAINT "CreatorTodo_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorTodo" ADD CONSTRAINT "CreatorTodo_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SelfTodo" ADD CONSTRAINT "SelfTodo_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WeeklyGoal" ADD CONSTRAINT "WeeklyGoal_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WeeklyGoal" ADD CONSTRAINT "WeeklyGoal_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UltraApplication" ADD CONSTRAINT "UltraApplication_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VaAssignment" ADD CONSTRAINT "VaAssignment_vaUserId_fkey" FOREIGN KEY ("vaUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VaAssignment" ADD CONSTRAINT "VaAssignment_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VaProfile" ADD CONSTRAINT "VaProfile_vaUserId_fkey" FOREIGN KEY ("vaUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VaWarmupTask" ADD CONSTRAINT "VaWarmupTask_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VaWarmupTask" ADD CONSTRAINT "VaWarmupTask_vaUserId_fkey" FOREIGN KEY ("vaUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WarmupTask" ADD CONSTRAINT "WarmupTask_vaUserId_fkey" FOREIGN KEY ("vaUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WarmupTask" ADD CONSTRAINT "WarmupTask_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WarmupTask" ADD CONSTRAINT "WarmupTask_connectedAccountId_fkey" FOREIGN KEY ("connectedAccountId") REFERENCES "ConnectedAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WarmupEntitlement" ADD CONSTRAINT "WarmupEntitlement_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VaInvite" ADD CONSTRAINT "VaInvite_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditorAssignment" ADD CONSTRAINT "EditorAssignment_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditorAssignment" ADD CONSTRAINT "EditorAssignment_editorUserId_fkey" FOREIGN KEY ("editorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditorAssignment" ADD CONSTRAINT "EditorAssignment_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditTask" ADD CONSTRAINT "EditTask_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditTask" ADD CONSTRAINT "EditTask_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditTask" ADD CONSTRAINT "EditTask_editorUserId_fkey" FOREIGN KEY ("editorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditTask" ADD CONSTRAINT "EditTask_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditBreak" ADD CONSTRAINT "EditBreak_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditBreak" ADD CONSTRAINT "EditBreak_editorUserId_fkey" FOREIGN KEY ("editorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostRevisionEvent" ADD CONSTRAINT "PostRevisionEvent_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorReferralCode" ADD CONSTRAINT "CreatorReferralCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralAttribution" ADD CONSTRAINT "ReferralAttribution_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralAttribution" ADD CONSTRAINT "ReferralAttribution_referredUserId_fkey" FOREIGN KEY ("referredUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralAttribution" ADD CONSTRAINT "ReferralAttribution_referralCodeId_fkey" FOREIGN KEY ("referralCodeId") REFERENCES "CreatorReferralCode"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralCommission" ADD CONSTRAINT "ReferralCommission_attributionId_fkey" FOREIGN KEY ("attributionId") REFERENCES "ReferralAttribution"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralCommission" ADD CONSTRAINT "ReferralCommission_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralCommission" ADD CONSTRAINT "ReferralCommission_withdrawalId_fkey" FOREIGN KEY ("withdrawalId") REFERENCES "ReferralWithdrawal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralWithdrawal" ADD CONSTRAINT "ReferralWithdrawal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLineItem" ADD CONSTRAINT "InvoiceLineItem_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityOpportunity" ADD CONSTRAINT "CommunityOpportunity_communityId_fkey" FOREIGN KEY ("communityId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityOpportunity" ADD CONSTRAINT "CommunityOpportunity_postedByUserId_fkey" FOREIGN KEY ("postedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityOpportunityApplication" ADD CONSTRAINT "CommunityOpportunityApplication_opportunityId_communityId_fkey" FOREIGN KEY ("opportunityId", "communityId") REFERENCES "CommunityOpportunity"("id", "communityId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityOpportunityApplication" ADD CONSTRAINT "CommunityOpportunityApplication_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ════════════════════════════════════════════════════════════════════════════
-- Non-schema-representable objects carried from the pre-2026-07-17 chain
-- ────────────────────────────────────────────────────────────────────────────
-- `prisma migrate diff` only emits what schema.prisma can express. The objects
-- below were created by raw SQL in the old chain and are INVISIBLE to the diff,
-- so a fresh database built from the schema body alone would silently lack them
-- while prod (which already applied them) keeps them. Each is reproduced here
-- with its source migration. Runs AFTER the schema body, so every referenced
-- table/column already exists.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── Partial UNIQUE indexes (Prisma cannot express a WHERE predicate) ────────

-- src: 20260703120000_campaign_master_name_exemption (final form; the
-- 20260608110000 WHERE "archivedAt" IS NULL version was DROP/re-created here).
-- Only ACTIVE, non-master campaigns must have a unique (userId, name).
CREATE UNIQUE INDEX "Campaign_userId_name_active_key"
  ON "Campaign" ("userId", "name")
  WHERE "archivedAt" IS NULL AND "isMaster" = false;

-- src: 20260708160000_ultra_inc8_edit_break — at most one OPEN edit-break per post.
CREATE UNIQUE INDEX "EditBreak_one_open_per_post"
  ON "EditBreak" ("scheduledPostId")
  WHERE "endedAt" IS NULL;

-- src: 20260618000000_marketplace_creator_profile — at most one LISTED portfolio
-- per claimed creator (unclaimed/unlisted rows never collide).
CREATE UNIQUE INDEX "Portfolio_userId_listed_unique"
  ON "Portfolio" ("userId")
  WHERE "userId" IS NOT NULL AND "marketplaceListed";

-- src: 20260521_pay_cycle_money_safety — one Payment per (payCycle, creator).
CREATE UNIQUE INDEX "Payment_payCycleId_creatorId_key"
  ON "Payment" ("payCycleId", "creatorId")
  WHERE "payCycleId" IS NOT NULL;

-- src: 20260705220000_referral_program — one in-flight withdrawal per user.
CREATE UNIQUE INDEX "ReferralWithdrawal_one_in_flight_per_user_idx"
  ON "ReferralWithdrawal" ("userId")
  WHERE "status" IN ('PENDING', 'PROCESSING');

-- src: 20260708180000_scope_va_grid_slot_unique (final form; the 20260708170000
-- ScheduledPost_campaignId_scheduledAt_active_key was DROP/re-created narrower here).
-- One active VA-grid post per (campaign, slot).
CREATE UNIQUE INDEX "ScheduledPost_campaignId_scheduledAt_vaGrid_active_key"
  ON "ScheduledPost" ("campaignId", "scheduledAt")
  WHERE "vaGridManaged" IS TRUE
    AND "campaignId" IS NOT NULL
    AND "status" IN ('SCHEDULED', 'PENDING_APPROVAL', 'PUBLISHING');

-- src: 20260710120000_platform_org — at most one platform org.
CREATE UNIQUE INDEX "User_one_platform_org_key"
  ON "User" ("isPlatformOrg")
  WHERE "isPlatformOrg" = true;

-- ─── Expression index (Prisma cannot express a functional index) ─────────────

-- src: 20260708150000_public_creator_lower_username_idx — case-insensitive handle
-- lookups: (platform, lower(username)).
CREATE INDEX IF NOT EXISTS "PublicCreator_platform_lower_username_idx"
  ON "PublicCreator" ("platform", lower("username"));

-- ─── Partial GIN index (Prisma cannot express a partial index) ───────────────
-- The three NON-partial GIN indexes from the old chain (SystemAlert_message_trgm_idx,
-- CommunityOpportunity_niches_gin, CommunityOpportunity_title_trgm) are NOT here:
-- they are declared directly in schema.prisma (@@index(..., type: Gin)) so the
-- schema body above emits them and `migrate diff` shows no drift. Only the PARTIAL
-- GIN below is non-representable and carried here.

-- src: 20260618000000_marketplace_creator_profile — tag-contains filter over
-- listed rows only (PARTIAL gin — Prisma is blind to partial indexes).
CREATE INDEX "Portfolio_marketplaceTags_gin_idx"
  ON "Portfolio" USING gin ("marketplaceTags")
  WHERE "marketplaceListed";

-- ─── ivfflat (pgvector) approximate-NN indexes — GUARDED, deferred on empty ──
-- The source chain guards these because older pgvector (Supabase) ERRORS creating
-- an ivfflat index on a 0-row table ("training set too small"); the worker
-- tolerates their absence and seq-scans until the corpus grows. On any FRESH
-- database (every table empty at migrate-deploy time) these are SKIPPED by design
-- and re-created by the operator/worker once data exists (see docs/RUNBOOK.md).
-- Reproduced guarded so the baseline is safe on both pg16 (0.8.2, NOTICE only) and
-- Supabase's older pgvector (hard error).

-- src: 20260521_inspiration_trend_corpus (TrendVideo_embedding_idx, originally
-- UNGUARDED) + 20260527055904_format_discovery (TrendVideo_embedding_ivfflat_idx,
-- PublicCreatorVideo_embedding_ivfflat_idx) + 20260528090000_format_description_embedding
-- (TrendingFormat_descriptionEmbedding_ivfflat_idx).
DO $$
BEGIN
  IF (SELECT COUNT(*) FROM "TrendVideo" WHERE embedding IS NOT NULL) > 0 THEN
    BEGIN
      CREATE INDEX IF NOT EXISTS "TrendVideo_embedding_idx"
        ON "TrendVideo" USING ivfflat ("embedding" vector_cosine_ops) WITH (lists = 100);
      CREATE INDEX IF NOT EXISTS "TrendVideo_embedding_ivfflat_idx"
        ON "TrendVideo" USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'TrendVideo ivfflat index creation skipped: %', SQLERRM;
    END;
  ELSE
    RAISE NOTICE 'TrendVideo has 0 embedded rows — skipping ivfflat index creation';
  END IF;

  IF (SELECT COUNT(*) FROM "PublicCreatorVideo" WHERE embedding IS NOT NULL) > 0 THEN
    BEGIN
      CREATE INDEX IF NOT EXISTS "PublicCreatorVideo_embedding_ivfflat_idx"
        ON "PublicCreatorVideo" USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'PublicCreatorVideo ivfflat index creation skipped: %', SQLERRM;
    END;
  ELSE
    RAISE NOTICE 'PublicCreatorVideo has 0 embedded rows — skipping ivfflat index creation';
  END IF;

  IF (SELECT COUNT(*) FROM "TrendingFormat" WHERE "clusterEmbedding" IS NOT NULL) > 0 THEN
    BEGIN
      CREATE INDEX IF NOT EXISTS "TrendingFormat_descriptionEmbedding_ivfflat_idx"
        ON "TrendingFormat" USING ivfflat ("descriptionEmbedding" vector_cosine_ops) WITH (lists = 100);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'TrendingFormat ivfflat index creation skipped: %', SQLERRM;
    END;
  ELSE
    RAISE NOTICE 'TrendingFormat has 0 embedded rows — skipping ivfflat index creation';
  END IF;
END
$$;

-- ─── Scalar-list NOT NULL (Prisma is blind to NOT NULL on array columns) ─────
-- src: 20260716130000_community_opportunities. The hand-authored migration made
-- "niches" TEXT[] NOT NULL; Prisma renders required scalar lists WITHOUT a DB-level
-- NOT NULL, so the schema body above emits a nullable column. Restore the constraint
-- so a raw NULL write cannot drift from the Prisma `String[]` type (empty DB → no rows,
-- so SET NOT NULL always succeeds here).
ALTER TABLE "CommunityOpportunity" ALTER COLUMN "niches" SET NOT NULL;

-- ─── CHECK constraints (Prisma cannot express CHECK) ─────────────────────────

-- src: 20260623000000_roadmap_week_organizer (final; replaced the 20260622000000
-- day-range CHECK of the same name).
ALTER TABLE "RoadmapStep"
  ADD CONSTRAINT "RoadmapStep_day_window_valid"
  CHECK (
    "week" >= 1
    AND "dueDayOffset" BETWEEN 0 AND 6
    AND ("startDayOffset" IS NULL OR ("startDayOffset" >= 0 AND "startDayOffset" < "dueDayOffset"))
  );

-- src: 20260624010000_creator_todo
ALTER TABLE "CreatorTodo"
  ADD CONSTRAINT "CreatorTodo_date_window_valid"
  CHECK ("startDate" IS NULL OR "startDate" <= "dueDate");

-- src: 20260625020000_self_todo
ALTER TABLE "SelfTodo"
  ADD CONSTRAINT "SelfTodo_date_window_valid"
  CHECK ("startDate" IS NULL OR "startDate" <= "dueDate");

-- src: 20260705190000_weekly_goal
ALTER TABLE "WeeklyGoal"
  ADD CONSTRAINT "WeeklyGoal_week_window_valid"
  CHECK ("weekStartDate" <= "dueDate");

-- src: 20260716130000_community_opportunities
ALTER TABLE "CommunityOpportunity"
  ADD CONSTRAINT "CommunityOpportunity_slots_positive"
  CHECK ("slots" IS NULL OR "slots" > 0);
ALTER TABLE "CommunityOpportunity"
  ADD CONSTRAINT "CommunityOpportunity_niches_card"
  CHECK (array_length("niches", 1) IS NULL OR array_length("niches", 1) <= 10);

-- ─── Trigger + backing function (Prisma cannot express triggers/functions) ───
-- src: 20260717000000_wise_eligibility_cutover_trigger. This is the TEMPORARY
-- Wise-eligibility cutover shim. Only the persistent FUNCTION + TRIGGER are carried;
-- the one-shot catch-up backfill UPDATE and the SET LOCAL lock_timeout from the
-- source are data/session concerns that are no-ops on a fresh database and are
-- deliberately omitted. Per the source, drop this shim in the first post-cutover
-- migration once both Vercel and the Railway worker run the new close-tx stamp.
CREATE OR REPLACE FUNCTION tmp_wise_eligibility_cutover_fn()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE "Payment"
     SET "wiseEligibleAtClose" = true
   WHERE "payCycleId" = NEW."id"
     AND "provider" = 'WISE'
     AND "status" IN ('PENDING', 'APPROVED')
     AND "wiseEligibleAtClose" = false;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tmp_wise_eligibility_cutover ON "PayCycle";
CREATE TRIGGER tmp_wise_eligibility_cutover
  AFTER UPDATE ON "PayCycle"
  FOR EACH ROW
  WHEN (OLD."status" IS DISTINCT FROM 'CLOSED' AND NEW."status" = 'CLOSED')
  EXECUTE FUNCTION tmp_wise_eligibility_cutover_fn();

-- ─── Row-Level Security (Prisma cannot express RLS) ──────────────────────────
-- src: consolidation of 20260526000000_enable_rls_on_public_tables,
-- 20260609110000 / 20260630000000_v3 / 20260707130000_v4 (all four were the same
-- idempotent dynamic loop, re-run to catch newly-added tables; ONE run after all
-- tables exist reaches the identical end state). Supabase exposes every public
-- table via PostgREST to the anon/authenticated roles; RLS with no policies =
-- implicit deny for those roles. The Prisma superuser has BYPASSRLS and is
-- unaffected.
--
-- ROLE-SAFE DEVIATION FROM THE VERBATIM SOURCE (load-bearing): the source did
-- `REVOKE ... FROM anon, authenticated` unconditionally. Those roles exist on
-- Supabase but NOT on a plain Postgres (docker/CI, a fresh non-Supabase DB), where
-- the unconditional REVOKE errors — THIS is the primary reason the old chain never
-- replayed from empty and the integration harness used `db push`. The REVOKEs are
-- therefore guarded on role existence; ENABLE ROW LEVEL SECURITY (the catalog-
-- observable control) always runs. On Supabase the behavior is identical to source.
DO $$
DECLARE
  r record;
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOR r IN
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', r.tablename);
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', r.tablename);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', r.tablename);
    END IF;
  END LOOP;

  IF has_anon THEN EXECUTE 'REVOKE USAGE ON SCHEMA public FROM anon'; END IF;
  IF has_auth THEN EXECUTE 'REVOKE USAGE ON SCHEMA public FROM authenticated'; END IF;
END $$;
