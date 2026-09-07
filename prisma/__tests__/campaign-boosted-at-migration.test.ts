/**
 * prisma/migrations/20260810120000_campaign_boosted_at — a SOURCE guard.
 *
 * ═══ WHY THIS MIGRATION NEEDS A TEST ═══════════════════════════════════════
 * Like its predecessor (20260809120000_v2_pricing_ladder), its correctness is
 * mostly an ABSENCE — and absences do not show up in a diff read six months
 * later. `Campaign."boostedAt"` decides WHICH of a creator's boosted campaigns
 * holds the plan's free slot, every month, so:
 *
 *   1. IT MUST BE NULLABLE WITH NO DEFAULT. A `DEFAULT now()` would stamp all
 *      195 existing campaigns with a boost date they never had, and every
 *      future reader that joins on it would treat them as boosted.
 *   2. THERE MUST BE NO BACKFILL. Every existing row is NORMAL (the previous
 *      migration added `fulfilment` with a DEFAULT and wrote no rows), so NULL
 *      is not a gap — it is the complete and correct answer for all of them.
 *   3. IT MUST BE METADATA-ONLY. A nullable column with no default is a
 *      catalog change on every PostgreSQL version, so it takes no long
 *      ACCESS EXCLUSIVE lock on a live "Campaign" table.
 *
 * A FILE-CONTENT test: it opens no database and needs none, exactly like the
 * other migration guards in this directory.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DIR = "20260810120000_campaign_boosted_at";

const SQL = readFileSync(
  fileURLToPath(new URL(`../migrations/${DIR}/migration.sql`, import.meta.url)),
  "utf8",
);

/**
 * Comments outnumber statements ~30:1 here, and every dangerous word this suite
 * looks for ("UPDATE", "DEFAULT", "now()") appears in prose EXPLAINING why it is
 * not there. Matching the raw text would pass on a file that says "do not
 * UPDATE" and fail on nothing — so the executable SQL is extracted first.
 * Line comments only; the file has no block comments.
 */
const STATEMENTS = SQL.split("\n")
  .map((line) => line.replace(/--.*$/, ""))
  .join("\n")
  .replace(/\s+/g, " ")
  .trim();

describe("Campaign.boostedAt — which boosted campaign is the free one", () => {
  it("adds ONE nullable timestamp column", () => {
    expect(STATEMENTS).toMatch(
      /ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "boostedAt" TIMESTAMP\(3\)/,
    );
    const alters = STATEMENTS.match(/ALTER TABLE [^;]+/g) ?? [];
    expect(alters).toHaveLength(1);
  });

  it("⛔ IS NULLABLE AND HAS NO DEFAULT — the whole safety property", () => {
    // `NOT NULL` would need a default, and any default is a lie: it stamps a
    // boost date onto 195 campaigns that were never boosted.
    expect(STATEMENTS).not.toMatch(/\bNOT NULL\b/i);
    expect(STATEMENTS).not.toMatch(/\bDEFAULT\b/i);
    expect(STATEMENTS).not.toMatch(/now\(\)/i);
    expect(STATEMENTS).not.toMatch(/CURRENT_TIMESTAMP/i);
  });

  it("⛔ CONTAINS NO BACKFILL", () => {
    expect(STATEMENTS).not.toMatch(/\bUPDATE\b/i);
    expect(STATEMENTS).not.toMatch(/\bINSERT\b/i);
    // ...and cannot smuggle one in through the fulfilment column either.
    expect(STATEMENTS).not.toMatch(/BOOSTED/);
  });

  it("DROPS NOTHING and touches ONLY Campaign", () => {
    expect(STATEMENTS).not.toMatch(/\bDROP\b/i);
    expect(STATEMENTS).not.toMatch(/\bTRUNCATE\b/i);
    expect(STATEMENTS).not.toMatch(/\bDELETE\b/i);
    const tables = new Set(
      [...STATEMENTS.matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]),
    );
    expect([...tables]).toEqual(["Campaign"]);
  });

  it("is safe to REPLAY", () => {
    // This file lives on a long-lived local branch and will be applied to
    // scratch databases repeatedly while the rest of V2 is built.
    expect(STATEMENTS).toMatch(/IF NOT EXISTS/);
  });

  it("adds NO index — nothing queries BY this column", () => {
    // Rows are located by ("userId", fulfilment = 'BOOSTED'), which
    // "Campaign_fulfilment_boosted_idx" (previous migration) already covers.
    // An index here would be pure write cost for an ORDER BY over a handful of
    // rows on the campaign table.
    expect(STATEMENTS).not.toMatch(/CREATE INDEX/i);
  });

  it("⛔ SORTS AFTER the migration that created the column it depends on", () => {
    // `prisma migrate deploy` applies in DIRECTORY-NAME order, and this column
    // is only meaningful alongside `Campaign.fulfilment`. Derived from the tree,
    // so renaming either directory fails here instead of at deploy time.
    const dirs = readdirSync(
      fileURLToPath(new URL("../migrations", import.meta.url)),
      { withFileTypes: true },
    )
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    const ladder = dirs.find((d) => d.endsWith("_v2_pricing_ladder"));
    expect(ladder, "the fulfilment migration must exist").toBeTruthy();
    expect(dirs.indexOf(DIR)).toBeGreaterThan(dirs.indexOf(ladder!));
  });

  it("⛔ IS NOT APPLIED — it is committed ahead of its deploy, and says so", () => {
    // Same posture as its predecessor. The repo-root .env.local points at the
    // PRODUCTION database, so `migrate dev` / `db push` from a dev machine
    // would mutate production; every migration here is hand-written.
    expect(SQL).toMatch(/WRITTEN, NOT APPLIED/);
  });
});
