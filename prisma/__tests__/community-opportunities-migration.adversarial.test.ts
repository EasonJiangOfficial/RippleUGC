/**
 * Guard for the Community Opportunities live objects, REPOINTED to the 2026-07-17
 * baseline.
 *
 * The 20260716130000_community_opportunities migration was squashed into
 * prisma/migrations/20260717000000_baseline (see prisma/migrations/README.md).
 * Representable objects (tables, enums, FKs, keyset indexes, composite uniques) are
 * emitted from schema.prisma and guarded by the baseline no-drift proof; this suite
 * pins the NON-representable objects a fresh DB must still have so a future edit that
 * drops them FAILS:
 *   - CHECK (slots>0) + niche-cardinality CHECK (Prisma cannot express CHECK);
 *   - niches TEXT[] NOT NULL (Prisma is blind to NOT NULL on scalar-list columns);
 *   - GIN(niches) + trgm(title) (declared via @@index(type: Gin) so they land in the
 *     baseline body — asserted here to lock the exact index name + opclass).
 * Plus a light structural sanity check on the two tables + their enums.
 *
 * STATIC read of the baseline migration.sql — not a live migration run.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const MIG_DIR = path.resolve(__dirname, "..", "migrations", "20260717000000_baseline");
const sql = readFileSync(path.join(MIG_DIR, "migration.sql"), "utf8");
// Whitespace-flattened so formatting can't hide a missing clause.
const flat = sql.replace(/\s+/g, " ");

describe("Community Opportunities (baseline) — CHECK constraints", () => {
  it("has positive-slots and niche-cardinality CHECK constraints", () => {
    expect(flat).toMatch(
      /"CommunityOpportunity_slots_positive" CHECK \("slots" IS NULL OR "slots" > 0\)/,
    );
    expect(flat).toMatch(
      /"CommunityOpportunity_niches_card" CHECK \(array_length\("niches", 1\) IS NULL OR array_length\("niches", 1\) <= 10\)/,
    );
  });

  it("keeps CommunityOpportunity.niches NOT NULL (carried scalar-list constraint)", () => {
    expect(flat).toMatch(
      /ALTER TABLE "CommunityOpportunity" ALTER COLUMN "niches" SET NOT NULL/i,
    );
  });
});

describe("Community Opportunities (baseline) — GIN + trgm indexes", () => {
  it("creates GIN(niches) + trgm(title) with the exact index names + opclass", () => {
    expect(flat).toMatch(
      /CREATE INDEX "CommunityOpportunity_niches_gin" ON "CommunityOpportunity" USING GIN \("niches"\)/i,
    );
    expect(flat).toMatch(
      /CREATE INDEX "CommunityOpportunity_title_trgm" ON "CommunityOpportunity" USING GIN \("title" gin_trgm_ops\)/i,
    );
  });

  it("enables the pg_trgm extension the trgm index needs", () => {
    expect(sql).toMatch(/CREATE EXTENSION IF NOT EXISTS pg_trgm/i);
  });
});

describe("Community Opportunities (baseline) — tables + enums + FKs", () => {
  it("creates the four namespaced enums", () => {
    expect(sql).toMatch(/CREATE TYPE "CommunityOpportunityKind" AS ENUM \('OPPORTUNITY', 'REFERRAL'\)/);
    expect(sql).toMatch(/CREATE TYPE "CommunityOpportunityStatus" AS ENUM \('PENDING', 'OPEN', 'CLOSED', 'REJECTED'\)/);
    expect(sql).toMatch(/CREATE TYPE "CommunityOpportunityApplicationStatus" AS ENUM \('PENDING', 'ACCEPTED', 'DECLINED'\)/);
    expect(sql).toMatch(/CREATE TYPE "CommunityOpportunityCloseReason" AS ENUM \('MANUAL', 'FULL'\)/);
  });

  it("creates both tables incl the decisionVersion dedupe column", () => {
    expect(sql).toMatch(/CREATE TABLE "CommunityOpportunity"/);
    expect(sql).toMatch(/CREATE TABLE "CommunityOpportunityApplication"/);
    expect(sql).toMatch(/"decisionVersion" INTEGER NOT NULL DEFAULT 0/);
  });

  it("enforces the composite parent-tenancy unique + the double-submit unique", () => {
    expect(flat).toMatch(/CREATE UNIQUE INDEX "CommunityOpportunity_id_communityId_key" ON "CommunityOpportunity"\("id", "communityId"\)/);
    expect(flat).toMatch(/CREATE UNIQUE INDEX "CommunityOpportunityApplication_opportunityId_applicantId_key" ON "CommunityOpportunityApplication"\("opportunityId", "applicantId"\)/);
  });

  it("cascades on community delete + composite parent FK, SET NULL on poster/applicant delete", () => {
    expect(flat).toMatch(
      /"CommunityOpportunity_communityId_fkey" FOREIGN KEY \("communityId"\) REFERENCES "User"\("id"\) ON DELETE CASCADE/,
    );
    expect(flat).toMatch(
      /"CommunityOpportunityApplication_opportunityId_communityId_fkey" FOREIGN KEY \("opportunityId", "communityId"\) REFERENCES "CommunityOpportunity"\("id", "communityId"\) ON DELETE CASCADE/,
    );
    expect(flat).toMatch(
      /"CommunityOpportunity_postedByUserId_fkey" FOREIGN KEY \("postedByUserId"\) REFERENCES "User"\("id"\) ON DELETE SET NULL/,
    );
    expect(flat).toMatch(
      /"CommunityOpportunityApplication_applicantId_fkey" FOREIGN KEY \("applicantId"\) REFERENCES "User"\("id"\) ON DELETE SET NULL/,
    );
  });
});
