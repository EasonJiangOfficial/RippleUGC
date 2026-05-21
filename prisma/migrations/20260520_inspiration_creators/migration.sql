-- Inspiration Creators page: Niches, Popular Creators, Trending Formats.
-- All changes are additive / nullable — no backfill required.

-- ─── Enum ───────────────────────────────────────────────────────────────────
CREATE TYPE "TrendingFormatNicheKind" AS ENUM ('CURRENT', 'EXPERIMENTAL');

-- ─── Niche ──────────────────────────────────────────────────────────────────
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

CREATE UNIQUE INDEX "Niche_name_key" ON "Niche"("name");
CREATE UNIQUE INDEX "Niche_slug_key" ON "Niche"("slug");
CREATE INDEX "Niche_sortOrder_idx" ON "Niche"("sortOrder");

-- ─── PublicCreator: Popular Creator fields ─────────────────────────────────
ALTER TABLE "PublicCreator" ADD COLUMN "isPopular" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PublicCreator" ADD COLUMN "popularNicheId" TEXT;
ALTER TABLE "PublicCreator" ADD COLUMN "popularRank" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "PublicCreator_isPopular_popularNicheId_idx" ON "PublicCreator"("isPopular", "popularNicheId");

ALTER TABLE "PublicCreator"
    ADD CONSTRAINT "PublicCreator_popularNicheId_fkey"
    FOREIGN KEY ("popularNicheId") REFERENCES "Niche"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── TrendingFormat ────────────────────────────────────────────────────────
CREATE TABLE "TrendingFormat" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrendingFormat_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TrendingFormat_isPublished_sortOrder_idx" ON "TrendingFormat"("isPublished", "sortOrder");

-- ─── TrendingFormatNiche ───────────────────────────────────────────────────
CREATE TABLE "TrendingFormatNiche" (
    "id" TEXT NOT NULL,
    "formatId" TEXT NOT NULL,
    "nicheId" TEXT NOT NULL,
    "kind" "TrendingFormatNicheKind" NOT NULL,

    CONSTRAINT "TrendingFormatNiche_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TrendingFormatNiche_formatId_nicheId_kind_key" ON "TrendingFormatNiche"("formatId", "nicheId", "kind");
CREATE INDEX "TrendingFormatNiche_nicheId_idx" ON "TrendingFormatNiche"("nicheId");

ALTER TABLE "TrendingFormatNiche"
    ADD CONSTRAINT "TrendingFormatNiche_formatId_fkey"
    FOREIGN KEY ("formatId") REFERENCES "TrendingFormat"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TrendingFormatNiche"
    ADD CONSTRAINT "TrendingFormatNiche_nicheId_fkey"
    FOREIGN KEY ("nicheId") REFERENCES "Niche"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── TrendingFormatExampleVideo ────────────────────────────────────────────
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

CREATE INDEX "TrendingFormatExampleVideo_formatId_sortOrder_idx" ON "TrendingFormatExampleVideo"("formatId", "sortOrder");

ALTER TABLE "TrendingFormatExampleVideo"
    ADD CONSTRAINT "TrendingFormatExampleVideo_formatId_fkey"
    FOREIGN KEY ("formatId") REFERENCES "TrendingFormat"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
