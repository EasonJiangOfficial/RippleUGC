-- Community Opportunities board (Feature 2) — data model.
--
-- ADDITIVE ONLY: four new enums, two brand-new tables (CommunityOpportunity +
-- CommunityOpportunityApplication) with their indexes/FKs, and ONE new DEFAULTED
-- column on User (opportunitiesEnabled BOOLEAN NOT NULL DEFAULT true — every
-- pre-existing row backfills to true safely). No DROP, no RENAME, no
-- NOT-NULL-without-default on an existing column. Safe to `migrate deploy` on
-- prod.
--
-- KEY INVARIANTS baked into the DDL:
--   * Org (COMMUNITY User) delete → CASCADE opportunities → (composite FK)
--     CASCADE applications. Creator delete → SET NULL on postedByUserId /
--     applicantId ("Former member" tombstone; row + status survive).
--   * The application's composite (opportunityId, communityId) FK references the
--     opportunity's (id, communityId) UNIQUE, making
--     `application.communityId == opportunity.communityId` a DB invariant — a
--     cross-community application row can never be inserted (round-1 F5).
--   * CHECK (slots > 0) and CHECK (niche cardinality <= 10) enforce the API caps
--     at the DB.
--
-- The two new tables ship RLS-locked (deny-all to anon/authenticated; the
-- service-role Prisma client bypasses RLS) — matches the v4 RLS pattern
-- (20260707130000_enable_rls_all_public_tables_v4) + docs/SECURITY.md. Missing
-- RLS would expose these tables via PostgREST. MONEY-FREE: no pay fields.

-- CreateEnum
CREATE TYPE "CommunityOpportunityKind" AS ENUM ('OPPORTUNITY', 'REFERRAL');

-- CreateEnum
CREATE TYPE "CommunityOpportunityStatus" AS ENUM ('PENDING', 'OPEN', 'CLOSED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CommunityOpportunityApplicationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED');

-- CreateEnum
CREATE TYPE "CommunityOpportunityCloseReason" AS ENUM ('MANUAL', 'FULL');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "opportunitiesEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "CommunityOpportunity" (
    "id" TEXT NOT NULL,
    "communityId" TEXT NOT NULL,
    "postedByUserId" TEXT,
    "title" VARCHAR(200) NOT NULL,
    "description" VARCHAR(2000),
    "niches" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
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
ALTER TABLE "CommunityOpportunity" ADD CONSTRAINT "CommunityOpportunity_communityId_fkey" FOREIGN KEY ("communityId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityOpportunity" ADD CONSTRAINT "CommunityOpportunity_postedByUserId_fkey" FOREIGN KEY ("postedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityOpportunityApplication" ADD CONSTRAINT "CommunityOpportunityApplication_opportunityId_communityId_fkey" FOREIGN KEY ("opportunityId", "communityId") REFERENCES "CommunityOpportunity"("id", "communityId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityOpportunityApplication" ADD CONSTRAINT "CommunityOpportunityApplication_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── DB CHECK constraints (not expressible in schema.prisma) ─────────────────
-- Positive slots (null = unlimited); niche cardinality capped at 10 (mirrors the
-- zod `niches` cap so a direct write can't exceed it either).
ALTER TABLE "CommunityOpportunity" ADD CONSTRAINT "CommunityOpportunity_slots_positive" CHECK ("slots" IS NULL OR "slots" > 0);
ALTER TABLE "CommunityOpportunity" ADD CONSTRAINT "CommunityOpportunity_niches_card" CHECK (array_length("niches", 1) IS NULL OR array_length("niches", 1) <= 10);

-- ─── GIN + trgm indexes for niche containment + title search ────────────────
-- pg_trgm is enabled at the database level (Supabase has it available);
-- `CREATE EXTENSION IF NOT EXISTS` is idempotent (precedent 20260527090000).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
-- Containment (`niches @> ARRAY[...]`) niche filter over the array column.
CREATE INDEX "CommunityOpportunity_niches_gin" ON "CommunityOpportunity" USING gin ("niches");
-- Leading-wildcard `title ILIKE %q%` search (Prisma `contains … insensitive`).
CREATE INDEX "CommunityOpportunity_title_trgm" ON "CommunityOpportunity" USING gin ("title" gin_trgm_ops);

-- ─── RLS v4: lock the two new tables (deny-all to anon/authenticated) ────────
ALTER TABLE "public"."CommunityOpportunity" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."CommunityOpportunity" FROM anon, authenticated;
ALTER TABLE "public"."CommunityOpportunityApplication" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."CommunityOpportunityApplication" FROM anon, authenticated;
