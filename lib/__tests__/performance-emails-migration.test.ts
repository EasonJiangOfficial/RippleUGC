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
