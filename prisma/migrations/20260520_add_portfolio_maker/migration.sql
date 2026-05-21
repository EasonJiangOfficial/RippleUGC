-- UGC Portfolio Maker (Feature B)
-- Adds the Portfolio, PortfolioAsset, PortfolioBrand, PortfolioMagicLink and
-- PortfolioJob models plus their supporting enums.

-- ─── Enums ───────────────────────────────────────────────────────────────────

CREATE TYPE "PortfolioStatus" AS ENUM (
  'PENDING',
  'GENERATING',
  'LIVE_TRIAL',
  'PAID',
  'GENERATION_FAILED',
  'TAKEN_DOWN',
  'DELETED'
);

CREATE TYPE "PortfolioJobType" AS ENUM (
  'INITIAL',
  'REGENERATION'
);

CREATE TYPE "PortfolioAssetKind" AS ENUM (
  'PROFILE_PIC',
  'LIFESTYLE',
  'METRIC_SCREENSHOT',
  'VIRAL_SCREENSHOT',
  'BRAND_LOGO',
  'HERO_BG'
);

CREATE TYPE "PortfolioMagicLinkPurpose" AS ENUM (
  'STATUS',
  'MANAGE'
);

-- ─── Portfolio ───────────────────────────────────────────────────────────────

CREATE TABLE "Portfolio" (
  "id"                      TEXT NOT NULL,
  "slug"                    TEXT NOT NULL,
  "email"                   TEXT NOT NULL,
  "status"                  "PortfolioStatus" NOT NULL DEFAULT 'PENDING',
  "formData"                JSONB NOT NULL,
  "briefVersion"            INTEGER NOT NULL DEFAULT 1,
  "vercelProjectId"         TEXT,
  "vercelDeploymentUrl"     TEXT,
  "subdomain"               TEXT,
  "customDomain"            TEXT,
  "customDomainVerified"    BOOLEAN NOT NULL DEFAULT false,
  "generationError"         TEXT,
  "generationLogs"          JSONB,
  "stripeCheckoutSessionId" TEXT,
  "stripePaymentIntentId"   TEXT,
  "paidAt"                  TIMESTAMP(3),
  "trialStartedAt"          TIMESTAMP(3),
  "trialEndsAt"             TIMESTAMP(3),
  "takenDownAt"             TIMESTAMP(3),
  "purgeAfter"              TIMESTAMP(3),
  "regenerationCount"       INTEGER NOT NULL DEFAULT 0,
  "regenLimit"              INTEGER NOT NULL DEFAULT 5,
  "createdAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"               TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Portfolio_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Portfolio_slug_key" ON "Portfolio"("slug");
CREATE UNIQUE INDEX "Portfolio_subdomain_key" ON "Portfolio"("subdomain");
CREATE UNIQUE INDEX "Portfolio_customDomain_key" ON "Portfolio"("customDomain");
CREATE UNIQUE INDEX "Portfolio_stripeCheckoutSessionId_key" ON "Portfolio"("stripeCheckoutSessionId");
CREATE UNIQUE INDEX "Portfolio_stripePaymentIntentId_key" ON "Portfolio"("stripePaymentIntentId");
CREATE INDEX "Portfolio_status_idx" ON "Portfolio"("status");
CREATE INDEX "Portfolio_email_idx" ON "Portfolio"("email");
CREATE INDEX "Portfolio_trialEndsAt_idx" ON "Portfolio"("trialEndsAt");
CREATE INDEX "Portfolio_purgeAfter_idx" ON "Portfolio"("purgeAfter");

-- ─── PortfolioAsset ──────────────────────────────────────────────────────────

CREATE TABLE "PortfolioAsset" (
  "id"          TEXT NOT NULL,
  "portfolioId" TEXT NOT NULL,
  "kind"        "PortfolioAssetKind" NOT NULL,
  "storagePath" TEXT NOT NULL,
  "mimeType"    TEXT NOT NULL,
  "sizeBytes"   INTEGER NOT NULL,
  "width"       INTEGER,
  "height"      INTEGER,
  "caption"     TEXT,
  "sortOrder"   INTEGER NOT NULL DEFAULT 0,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "PortfolioAsset_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PortfolioAsset_storagePath_key" ON "PortfolioAsset"("storagePath");
CREATE INDEX "PortfolioAsset_portfolioId_idx" ON "PortfolioAsset"("portfolioId");

ALTER TABLE "PortfolioAsset"
  ADD CONSTRAINT "PortfolioAsset_portfolioId_fkey"
  FOREIGN KEY ("portfolioId") REFERENCES "Portfolio"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── PortfolioBrand ──────────────────────────────────────────────────────────

CREATE TABLE "PortfolioBrand" (
  "id"         TEXT NOT NULL,
  "name"       TEXT NOT NULL,
  "slug"       TEXT NOT NULL,
  "logoPath"   TEXT NOT NULL,
  "websiteUrl" TEXT,
  "active"     BOOLEAN NOT NULL DEFAULT true,
  "sortOrder"  INTEGER NOT NULL DEFAULT 0,
  "createdBy"  TEXT,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"  TIMESTAMP(3) NOT NULL,

  CONSTRAINT "PortfolioBrand_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PortfolioBrand_name_key" ON "PortfolioBrand"("name");
CREATE UNIQUE INDEX "PortfolioBrand_slug_key" ON "PortfolioBrand"("slug");
CREATE INDEX "PortfolioBrand_active_idx" ON "PortfolioBrand"("active");

-- ─── PortfolioMagicLink ──────────────────────────────────────────────────────

CREATE TABLE "PortfolioMagicLink" (
  "id"          TEXT NOT NULL,
  "portfolioId" TEXT NOT NULL,
  "email"       TEXT NOT NULL,
  "tokenHash"   TEXT NOT NULL,
  "purpose"     "PortfolioMagicLinkPurpose" NOT NULL DEFAULT 'MANAGE',
  "expiresAt"   TIMESTAMP(3) NOT NULL,
  "consumedAt"  TIMESTAMP(3),
  "lastUsedAt"  TIMESTAMP(3),
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "PortfolioMagicLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PortfolioMagicLink_tokenHash_key" ON "PortfolioMagicLink"("tokenHash");
CREATE INDEX "PortfolioMagicLink_portfolioId_idx" ON "PortfolioMagicLink"("portfolioId");
CREATE INDEX "PortfolioMagicLink_email_idx" ON "PortfolioMagicLink"("email");

ALTER TABLE "PortfolioMagicLink"
  ADD CONSTRAINT "PortfolioMagicLink_portfolioId_fkey"
  FOREIGN KEY ("portfolioId") REFERENCES "Portfolio"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── PortfolioJob ────────────────────────────────────────────────────────────

CREATE TABLE "PortfolioJob" (
  "id"           TEXT NOT NULL,
  "portfolioId"  TEXT NOT NULL,
  "type"         "PortfolioJobType" NOT NULL,
  "bullJobId"    TEXT,
  "status"       TEXT NOT NULL DEFAULT 'QUEUED',
  "feedback"     TEXT,
  "startedAt"    TIMESTAMP(3),
  "finishedAt"   TIMESTAMP(3),
  "errorMessage" TEXT,
  "durationMs"   INTEGER,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "PortfolioJob_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PortfolioJob_portfolioId_idx" ON "PortfolioJob"("portfolioId");
CREATE INDEX "PortfolioJob_status_idx" ON "PortfolioJob"("status");

ALTER TABLE "PortfolioJob"
  ADD CONSTRAINT "PortfolioJob_portfolioId_fkey"
  FOREIGN KEY ("portfolioId") REFERENCES "Portfolio"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
