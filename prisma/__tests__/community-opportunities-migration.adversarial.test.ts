/**
 * ADVERSARIAL migration guard for the Community Opportunities tables.
 *
 * The repo has NO live-DB test harness (vitest mocks Prisma, CI has no Postgres),
 * so — exactly like the EditBreak precedent (edit-break-migration.adversarial) —
 * this is a REGEX guard over the raw migration.sql. It does NOT execute the
 * migration or introspect real FK actions/RLS/indexes; real-DB introspection is a
 * DEFERRED sim-vs-live CONCERN (plan §9d / §11). What it DOES pin, so a future
 * edit that weakens any of it FAILS here:
 *   - additive-only (no DROP/RENAME/destructive ALTER);
 *   - the v4 RLS enable + REVOKE stanzas on BOTH new tables;
 *   - the community CASCADE FK, the composite (opportunityId,communityId) parent
 *     FK with ON DELETE CASCADE, and the SET NULL poster/applicant FKs;
 *   - the CHECK (slots>0) + niche-cardinality constraints, GIN(niches),
 *     trgm(title);
 *   - every keyset index + both composite uniques + the decisionVersion column;
 *   - the migration timestamp orders after the prior head (20260716120000).
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const PRIOR_HEAD_TS = 20260716120000; // 20260716120000_admin_invoicing (§CLAUDE.md head)
const MIG_NAME = "20260716130000_community_opportunities";
const MIG_DIR = path.resolve(__dirname, "..", "migrations", MIG_NAME);
const sql = readFileSync(path.join(MIG_DIR, "migration.sql"), "utf8");

// DDL only — strip `--` comment lines (the header prose says "No DROP, no
// RENAME", which would false-positive the destructive-DDL guards).
const ddl = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");
const upper = ddl.toUpperCase();
// Whitespace-flattened DDL so formatting can't hide a missing clause.
const flat = ddl.replace(/\s+/g, " ");

describe("Community Opportunities migration — additive-only", () => {
  it("contains NO destructive DDL (DROP / RENAME / DROP DEFAULT / SET NOT NULL on existing cols)", () => {
    expect(upper).not.toMatch(/DROP\s+TABLE/);
    expect(upper).not.toMatch(/DROP\s+COLUMN/);
    expect(upper).not.toMatch(/RENAME/);
    expect(upper).not.toMatch(/ALTER\s+COLUMN[\s\S]*?DROP\s+DEFAULT/);
    expect(upper).not.toMatch(/ALTER\s+COLUMN[\s\S]*?SET\s+NOT\s+NULL/);
  });

  it("adds opportunitiesEnabled to User as a safe DEFAULTED boolean (backfills)", () => {
    expect(sql).toMatch(
      /ALTER TABLE "User" ADD COLUMN\s+"opportunitiesEnabled" BOOLEAN NOT NULL DEFAULT true/,
    );
  });

  it("creates the four namespaced enums (CREATE TYPE precedes the tables)", () => {
    expect(sql).toMatch(/CREATE TYPE "CommunityOpportunityKind" AS ENUM \('OPPORTUNITY', 'REFERRAL'\)/);
    expect(sql).toMatch(/CREATE TYPE "CommunityOpportunityStatus" AS ENUM \('PENDING', 'OPEN', 'CLOSED', 'REJECTED'\)/);
    expect(sql).toMatch(/CREATE TYPE "CommunityOpportunityApplicationStatus" AS ENUM \('PENDING', 'ACCEPTED', 'DECLINED'\)/);
    expect(sql).toMatch(/CREATE TYPE "CommunityOpportunityCloseReason" AS ENUM \('MANUAL', 'FULL'\)/);
  });

  it("creates both tables with the audit + decisionVersion columns", () => {
    expect(sql).toMatch(/CREATE TABLE "CommunityOpportunity"/);
    expect(sql).toMatch(/CREATE TABLE "CommunityOpportunityApplication"/);
    for (const col of ["openedAt", "moderatedAt", "moderatedByUserId", "closedAt", "closeReason"]) {
      expect(sql, `opportunity audit column ${col} missing`).toContain(`"${col}"`);
    }
    // decisionVersion is what keeps the notification dedupe key unique per
    // decision (plan §2.4/§5) — an INTEGER NOT NULL DEFAULT 0.
    expect(sql).toMatch(/"decisionVersion" INTEGER NOT NULL DEFAULT 0/);
    for (const col of ["decidedAt", "decidedByUserId"]) {
      expect(sql, `application audit column ${col} missing`).toContain(`"${col}"`);
    }
  });
});

describe("Community Opportunities migration — FK delete behavior", () => {
  it("CASCADEs opportunities on community-org delete", () => {
    expect(flat).toMatch(
      /"CommunityOpportunity_communityId_fkey" FOREIGN KEY \("communityId"\) REFERENCES "User"\("id"\) ON DELETE CASCADE/,
    );
  });

  it("SET NULLs the poster on creator delete (Former-member tombstone)", () => {
    expect(flat).toMatch(
      /"CommunityOpportunity_postedByUserId_fkey" FOREIGN KEY \("postedByUserId"\) REFERENCES "User"\("id"\) ON DELETE SET NULL/,
    );
  });

  it("enforces the composite parent-tenancy FK with ON DELETE CASCADE", () => {
    // application.(opportunityId, communityId) -> opportunity.(id, communityId):
    // makes application.communityId == parent.communityId a DB invariant, and a
    // parent delete cascades the application away.
    expect(flat).toMatch(
      /"CommunityOpportunityApplication_opportunityId_communityId_fkey" FOREIGN KEY \("opportunityId", "communityId"\) REFERENCES "CommunityOpportunity"\("id", "communityId"\) ON DELETE CASCADE/,
    );
  });

  it("SET NULLs the applicant on creator delete (Former-member tombstone)", () => {
    expect(flat).toMatch(
      /"CommunityOpportunityApplication_applicantId_fkey" FOREIGN KEY \("applicantId"\) REFERENCES "User"\("id"\) ON DELETE SET NULL/,
    );
  });
});

describe("Community Opportunities migration — RLS v4 (mandatory, both tables)", () => {
  it("enables RLS + revokes anon/authenticated on CommunityOpportunity", () => {
    expect(sql).toMatch(/ALTER TABLE "public"\."CommunityOpportunity" ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE "public"\."CommunityOpportunity" FROM anon, authenticated/);
  });

  it("enables RLS + revokes anon/authenticated on CommunityOpportunityApplication", () => {
    expect(sql).toMatch(/ALTER TABLE "public"\."CommunityOpportunityApplication" ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE "public"\."CommunityOpportunityApplication" FROM anon, authenticated/);
  });
});

describe("Community Opportunities migration — CHECKs + GIN + trgm", () => {
  it("has positive-slots and niche-cardinality CHECK constraints", () => {
    expect(flat).toMatch(
      /"CommunityOpportunity_slots_positive" CHECK \("slots" IS NULL OR "slots" > 0\)/,
    );
    expect(flat).toMatch(
      /"CommunityOpportunity_niches_card" CHECK \(array_length\("niches", 1\) IS NULL OR array_length\("niches", 1\) <= 10\)/,
    );
  });

  // (J5-2 / codex #4) The `niches` column MUST be NOT NULL so the DB matches the
  // required Prisma scalar list (`niches String[] @default([])`). The DEFAULT
  // backfills omitted inserts; NOT NULL forbids a raw NULL write that would drift
  // from the Prisma type and break `opp.niches.length` reads. This migration is
  // branch-only + unapplied, so it is fixed in place (not via a follow-up ALTER).
  it("declares the CommunityOpportunity.niches column NOT NULL with an empty-array default", () => {
    expect(flat).toMatch(/"niches" TEXT\[\] NOT NULL DEFAULT ARRAY\[\]::TEXT\[\]/);
  });

  it("creates the pg_trgm extension + GIN(niches) + trgm(title) indexes", () => {
    expect(sql).toMatch(/CREATE EXTENSION IF NOT EXISTS pg_trgm/);
    expect(sql).toMatch(/CREATE INDEX "CommunityOpportunity_niches_gin" ON "CommunityOpportunity" USING gin \("niches"\)/);
    expect(sql).toMatch(/CREATE INDEX "CommunityOpportunity_title_trgm" ON "CommunityOpportunity" USING gin \("title" gin_trgm_ops\)/);
  });
});

describe("Community Opportunities migration — keyset indexes + composite uniques", () => {
  it("ships every opportunity keyset/browse index (incl member-own-referral + SET-NULL leader)", () => {
    expect(flat).toMatch(/ON "CommunityOpportunity"\("communityId", "status", "createdAt" DESC, "id" DESC\)/);
    expect(flat).toMatch(/ON "CommunityOpportunity"\("communityId", "createdAt" DESC, "id" DESC\)/);
    expect(flat).toMatch(/ON "CommunityOpportunity"\("communityId", "status", "deadline"\)/);
    // member-own-referral browse (Q2 own-pending badge)
    expect(flat).toMatch(/ON "CommunityOpportunity"\("communityId", "postedByUserId", "status", "createdAt" DESC, "id" DESC\)/);
    // leading index for the postedByUserId SET NULL path
    expect(flat).toMatch(/CREATE INDEX "CommunityOpportunity_postedByUserId_idx" ON "CommunityOpportunity"\("postedByUserId"\)/);
  });

  it("ships every application keyset index (incl UNFILTERED queue + applicantId SET-NULL)", () => {
    // UNFILTERED leader queue keyset (F10 — no forced status sort)
    expect(flat).toMatch(/ON "CommunityOpportunityApplication"\("opportunityId", "createdAt" DESC, "id" DESC\)/);
    // FILTERED leader queue keyset
    expect(flat).toMatch(/ON "CommunityOpportunityApplication"\("opportunityId", "status", "createdAt" DESC, "id" DESC\)/);
    // applications/mine keyset
    expect(flat).toMatch(/ON "CommunityOpportunityApplication"\("communityId", "applicantId", "createdAt" DESC, "id" DESC\)/);
    // leading index for the applicantId SET NULL path
    expect(flat).toMatch(/CREATE INDEX "CommunityOpportunityApplication_applicantId_idx" ON "CommunityOpportunityApplication"\("applicantId"\)/);
  });

  it("ships the composite parent-tenancy unique + the double-submit unique", () => {
    expect(flat).toMatch(/CREATE UNIQUE INDEX "CommunityOpportunity_id_communityId_key" ON "CommunityOpportunity"\("id", "communityId"\)/);
    expect(flat).toMatch(/CREATE UNIQUE INDEX "CommunityOpportunityApplication_opportunityId_applicantId_key" ON "CommunityOpportunityApplication"\("opportunityId", "applicantId"\)/);
  });
});

describe("Community Opportunities migration — ordering + tree integrity", () => {
  it("the migration folder timestamp orders AFTER the prior head", () => {
    const ts = Number(MIG_NAME.slice(0, 14));
    expect(ts).toBeGreaterThan(PRIOR_HEAD_TS);
  });

  it("the folder exists in the migrations tree", () => {
    const dirs = readdirSync(path.resolve(__dirname, "..", "migrations"));
    expect(dirs).toContain(MIG_NAME);
  });

  it("every dir in prisma/migrations holds a migration.sql (a stray dir P3015-fails migrate deploy)", () => {
    const migRoot = path.resolve(__dirname, "..", "migrations");
    const entries = readdirSync(migRoot, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const contents = readdirSync(path.join(migRoot, e.name));
      expect(
        contents,
        `prisma/migrations/${e.name} has no migration.sql — prisma migrate deploy will P3015-fail`,
      ).toContain("migration.sql");
    }
  });
});
