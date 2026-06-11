/**
 * Migration guard tests for the creator performance email feature: both new
 * migrations must be ADDITIVE (column adds only, no drops/renames/type
 * changes) and GUARDED (IF NOT EXISTS) so drift-safe re-application and
 * parallel-branch ordering can never fail them.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const MIGRATIONS = [
  {
    name: "20260613000000_platform_post_milestone_emailed_views",
    table: '"PlatformPost"',
    column: '"milestoneEmailedViews"',
    // Nullable on purpose: null = never emailed.
    mustNotContain: ["NOT NULL"],
  },
  {
    name: "20260613010000_user_email_on_performance",
    table: '"User"',
    column: '"emailOnPerformance"',
    mustNotContain: [],
  },
] as const;

function readMigration(name: string): string {
  return readFileSync(
    join(process.cwd(), "prisma", "migrations", name, "migration.sql"),
    "utf-8",
  );
}

describe.each(MIGRATIONS)("migration $name", ({ name, table, column, mustNotContain }) => {
  const sql = readMigration(name);
  const statements = sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--") && l.trim().length > 0);

  it("only ADDs a guarded column on the right table", () => {
    expect(statements).toHaveLength(1);
    const stmt = statements[0];
    expect(stmt).toContain(`ALTER TABLE ${table}`);
    expect(stmt).toContain(`ADD COLUMN IF NOT EXISTS ${column}`);
  });

  it("is strictly additive (no destructive keywords)", () => {
    const upper = sql.toUpperCase();
    for (const keyword of ["DROP ", "RENAME ", "ALTER COLUMN", "DELETE ", "UPDATE "]) {
      expect(upper).not.toContain(keyword);
    }
    for (const forbidden of mustNotContain) {
      expect(statements[0]).not.toContain(forbidden);
    }
  });
});

// ── Backfill migration (incident 2026-06-11) ────────────────────────────────
//
// The column-add above shipped WITHOUT a backfill, so the congrats cron saw
// the platform's entire history as "newly crossed" and flooded 200 emails,
// exhausting the Resend daily quota. This data-only migration marks every
// existing post as already congratulated at its current tier. These tests pin
// the safety properties, not the formatting.

describe("migration 20260614000000_backfill_milestone_emailed_views", () => {
  const sql = readMigration("20260614000000_backfill_milestone_emailed_views");
  const upper = sql.toUpperCase();

  it("is guarded on column existence so an out-of-order or fresh-DB apply cannot explode", () => {
    expect(sql).toContain("information_schema.columns");
    expect(sql).toContain("milestoneEmailedViews");
    expect(sql).toContain("RETURN;");
  });

  it("only ever RAISES the marker (idempotent, re-run safe)", () => {
    expect(sql).toContain('"milestoneEmailedViews" IS NULL');
    expect(sql).toMatch(/"milestoneEmailedViews"\s*<\s*sub\.tier/);
  });

  it("scopes to posts at/above the first tier", () => {
    // WHERE prefix + word boundary: the CASE arm `>= 500000` would satisfy
    // a bare `>= 5000` prefix match even with the WHERE clause deleted.
    expect(sql).toMatch(/WHERE "viewCount"\s*>=\s*5000\b/);
  });

  it("CASE tiers mirror the canonical MILESTONE_TIERS (drift pin)", () => {
    // Inlined canonical values — if lib/milestones/select.ts tiers ever
    // change, this migration is already applied history and must NOT change
    // with them; the pin documents that coupling decision explicitly.
    // Word-boundary regex: a bare substring check would let "THEN 50000"
    // satisfy the 5000 assertion. The first tier is the CASE's ELSE branch.
    for (const tier of [10000, 50000, 100000, 500000, 1000000]) {
      expect(sql).toMatch(new RegExp(`THEN ${tier}\\b`));
    }
    expect(sql).toMatch(/ELSE 5000\b/);
  });

  it("touches nothing destructive (UPDATE-only data migration)", () => {
    for (const keyword of [
      "DROP ",
      "DELETE ",
      "TRUNCATE",
      "ALTER COLUMN",
      "RENAME ",
      "INSERT ",
    ]) {
      expect(upper).not.toContain(keyword);
    }
  });
});
