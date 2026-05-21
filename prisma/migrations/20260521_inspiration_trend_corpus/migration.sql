-- Inspiration Creators v2 — continuously-ingested UGC trend corpus.
--
-- Adds the TrendVideo + TrendVideoMetric tables that power the LightReel-style
-- semantic search + Ask RAG agent. All changes are additive — no backfill.
--
-- Requires the pgvector extension (Supabase Postgres ships it). The `embedding`
-- column is vector(1536) — text-embedding-3-small dimensionality.

-- ─── pgvector extension ─────────────────────────────────────────────────────
CREATE EXTENSION IF NOT EXISTS vector;

-- ─── TrendVideo ─────────────────────────────────────────────────────────────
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
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrendVideo_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TrendVideo_platform_platformVideoId_key"
    ON "TrendVideo"("platform", "platformVideoId");
CREATE INDEX "TrendVideo_nicheId_postedAt_idx"
    ON "TrendVideo"("nicheId", "postedAt");
CREATE INDEX "TrendVideo_enrichedAt_idx"
    ON "TrendVideo"("enrichedAt");
CREATE INDEX "TrendVideo_nicheId_format_idx"
    ON "TrendVideo"("nicheId", "format");

-- Approximate-nearest-neighbour index for cosine similarity search.
-- ivfflat needs data to build well; lists=100 is fine for a corpus this size.
CREATE INDEX "TrendVideo_embedding_idx"
    ON "TrendVideo" USING ivfflat ("embedding" vector_cosine_ops) WITH (lists = 100);

ALTER TABLE "TrendVideo"
    ADD CONSTRAINT "TrendVideo_nicheId_fkey"
    FOREIGN KEY ("nicheId") REFERENCES "Niche"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── TrendVideoMetric ───────────────────────────────────────────────────────
CREATE TABLE "TrendVideoMetric" (
    "id" TEXT NOT NULL,
    "trendVideoId" TEXT NOT NULL,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrendVideoMetric_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TrendVideoMetric_trendVideoId_capturedAt_idx"
    ON "TrendVideoMetric"("trendVideoId", "capturedAt");

ALTER TABLE "TrendVideoMetric"
    ADD CONSTRAINT "TrendVideoMetric_trendVideoId_fkey"
    FOREIGN KEY ("trendVideoId") REFERENCES "TrendVideo"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
