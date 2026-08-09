/**
 * prisma/migrations/20260809120000_v2_pricing_ladder — a SOURCE guard.
 *
 * ═══ WHY THIS MIGRATION NEEDS A TEST AT ALL ════════════════════════════════
 * It is the one migration in this repo whose SAFETY PROPERTY is an ABSENCE. It
 * adds two columns to live tables holding 195 campaigns and every scheduled post
 * ever made, and its correctness rests entirely on:
 *
 *   1. `DEFAULT 'NORMAL'` / `DEFAULT false` — which is what puts every existing
 *      row on the FREE side of a paid distinction without touching one of them;
 *      and
 *   2. THERE BEING NO BACKFILL. An `UPDATE ... SET fulfilment = 'BOOSTED'` that
 *      guessed which campaigns "look boosted" would enrol live customers in a
 *      $25/month cost they never asked for — ~$4,875/month across the 195 —
 *      and there is no undo for money already spent at the partner.
 *
 * An absence cannot be caught by reading the diff six months from now, so it is
 * asserted here. This is a FILE-CONTENT test: it opens no database and needs
 * none, exactly like the other migration guards in this directory.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SQL = readFileSync(
  fileURLToPath(
    new URL("../migrations/20260809120000_v2_pricing_ladder/migration.sql", import.meta.url),
  ),
  "utf8",
);

/**
 * Comments outnumber statements ~4:1 in this file, and every dangerous word
 * this suite looks for ("UPDATE", "BOOSTED", "DROP") appears in prose that
 * EXPLAINS why it is not there. Matching the raw text would pass on a file that
 * says "do not UPDATE" and fail on nothing — so the executable SQL is extracted
 * first. Line comments only; the file has no block comments.
 */
const STATEMENTS = SQL.split("\n")
  .map((line) => line.replace(/--.*$/, ""))
  .join("\n")
  .replace(/\s+/g, " ")
  .trim();

describe("Campaign.fulfilment — the NORMAL/BOOSTED split", () => {
  it("creates the enum with exactly two values, guarded on the catalog", () => {
    // Postgres has no CREATE TYPE IF NOT EXISTS, so the guard is by hand.
    expect(STATEMENTS).toMatch(
      /CREATE TYPE "CampaignFulfilment" AS ENUM \('NORMAL', 'BOOSTED'\)/,
    );
    expect(STATEMENTS).toMatch(/pg_type WHERE typname = 'CampaignFulfilment'/);
  });

  it("⛔ ADDS THE COLUMN WITH A 'NORMAL' DEFAULT — every existing campaign is FREE", () => {
    expect(STATEMENTS).toMatch(
      /ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "fulfilment" "CampaignFulfilment" NOT NULL DEFAULT 'NORMAL'/,
    );
  });

  it("⛔ CONTAINS NO BACKFILL — nothing may write BOOSTED to an existing row", () => {
    // THE assertion in this file. A single UPDATE here is ~$4,875/month of
    // partner cost on customers who never asked to be boosted.
    expect(STATEMENTS).not.toMatch(/\bUPDATE\b/i);
    expect(STATEMENTS).not.toMatch(/\bINSERT\b/i);
    // 'BOOSTED' may appear in EXACTLY TWO places, both of which are READS: the
    // enum declaration, and the partial index's WHERE. Anywhere else it is a
    // write. Counting is the point — a third occurrence is what a backfill,
    // a DEFAULT flip, or a "just fix this one customer" UPDATE would look like.
    const boostedLiterals = STATEMENTS.match(/'BOOSTED'/g) ?? [];
    expect(boostedLiterals).toHaveLength(2);
    expect(STATEMENTS).toMatch(/ENUM \('NORMAL', 'BOOSTED'\)/);
    expect(STATEMENTS).toMatch(/WHERE "fulfilment" = 'BOOSTED'/);
    // The DEFAULT is NORMAL, never BOOSTED — the other way a mass-boost lands.
    expect(STATEMENTS).toMatch(/"fulfilment" "CampaignFulfilment" NOT NULL DEFAULT 'NORMAL'/);
    expect(STATEMENTS).not.toMatch(/DEFAULT 'BOOSTED'/);
  });

  it("indexes only the BOOSTED rows, and not CONCURRENTLY", () => {
    // Partial: boosted campaigns are the rare, expensive case, and the index
    // must never be chosen for the overwhelmingly common NORMAL scan.
    // Not CONCURRENTLY: `prisma migrate deploy` runs each file in ONE
    // transaction and CREATE INDEX CONCURRENTLY cannot run inside one.
    expect(STATEMENTS).toMatch(/CREATE INDEX IF NOT EXISTS "Campaign_fulfilment_boosted_idx"/);
    expect(STATEMENTS).toMatch(/WHERE "fulfilment" = 'BOOSTED'/);
    expect(STATEMENTS).not.toMatch(/CONCURRENTLY/i);
  });
});

describe("ScheduledPost.premiumRail — which rail a post chose", () => {
  it("⛔ ADDS THE COLUMN DEFAULTED TO false — every existing post is on the free rail", () => {
    // Correct rather than merely safe: the premium rail did not exist when those
    // posts were created and none of them was charged for it.
    expect(STATEMENTS).toMatch(
      /ALTER TABLE "ScheduledPost" ADD COLUMN IF NOT EXISTS "premiumRail" BOOLEAN NOT NULL DEFAULT false/,
    );
  });
});

describe("the migration is safe to REPLAY and safe to APPLY", () => {
  it("every DDL statement is idempotent", () => {
    // This file lives on a long-lived local branch and will be applied to
    // scratch databases repeatedly while the rest of V2 is built.
    const alters = STATEMENTS.match(/ALTER TABLE [^;]+/g) ?? [];
    expect(alters.length).toBe(2);
    for (const stmt of alters) expect(stmt).toMatch(/IF NOT EXISTS/);
    expect(STATEMENTS).toMatch(/CREATE INDEX IF NOT EXISTS/);
  });

  it("DROPS NOTHING", () => {
    expect(STATEMENTS).not.toMatch(/\bDROP\b/i);
    expect(STATEMENTS).not.toMatch(/\bTRUNCATE\b/i);
    expect(STATEMENTS).not.toMatch(/\bDELETE\b/i);
  });

  it("touches ONLY Campaign and ScheduledPost", () => {
    const tables = new Set(
      [...STATEMENTS.matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]),
    );
    expect([...tables].sort()).toEqual(["Campaign", "ScheduledPost"]);
  });
});
