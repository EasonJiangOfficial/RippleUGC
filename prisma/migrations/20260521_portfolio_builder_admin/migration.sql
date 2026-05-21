-- Portfolio Builder admin dashboard — additive schema only (drift-safe).
--
-- 1. PortfolioBrand provenance + moderation columns (defaults keep every
--    existing row valid: pre-existing rows are ADMIN/APPROVED).
-- 2. New PortfolioSettings table — single-row admin config for the Portfolio
--    Maker (price, trial length, generation on/off, API fallback, caps).

-- ─── 1. New enums for brand provenance + moderation ──────────────────────────
CREATE TYPE "PortfolioBrandSource" AS ENUM ('ADMIN', 'USER_SUBMITTED');
CREATE TYPE "PortfolioBrandStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- ─── 2. PortfolioBrand additive columns ──────────────────────────────────────
ALTER TABLE "PortfolioBrand"
  ADD COLUMN "source" "PortfolioBrandSource" NOT NULL DEFAULT 'ADMIN',
  ADD COLUMN "status" "PortfolioBrandStatus" NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN "mergedIntoId" TEXT,
  ADD COLUMN "submittedByPortfolioId" TEXT;

CREATE INDEX "PortfolioBrand_source_status_idx"
  ON "PortfolioBrand" ("source", "status");

-- ─── 3. PortfolioSettings — single-row admin config table ────────────────────
CREATE TABLE "PortfolioSettings" (
  "id"                   TEXT NOT NULL DEFAULT 'default',
  "priceUsd"             DECIMAL(12, 2) NOT NULL DEFAULT 50,
  "trialPreviewDays"     INTEGER NOT NULL DEFAULT 3,
  "generationEnabled"    BOOLEAN NOT NULL DEFAULT true,
  "apiFallbackEnabled"   BOOLEAN NOT NULL DEFAULT false,
  "maxGenerationsPerDay" INTEGER NOT NULL DEFAULT 25,
  "defaultRegenLimit"    INTEGER NOT NULL DEFAULT 5,
  "updatedAt"            TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PortfolioSettings_pkey" PRIMARY KEY ("id")
);
