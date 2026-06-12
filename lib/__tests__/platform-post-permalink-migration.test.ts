/**
 * Migration guard for the PlatformPost.permalinkUrl column (B3): the
 * migration must be ADDITIVE (one guarded column add, no drops/renames/type
 * changes) and NULLABLE (legacy rows + direct TikTok/YouTube syncs leave it
 * null), so drift-safe re-application and parallel-branch ordering can never
 * fail it. Pattern: lib/__tests__/performance-emails-migration.test.ts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const MIGRATION = "20260617000000_platform_post_permalink";

const sql = readFileSync(
  join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"),
  "utf-8",
);

describe(`migration ${MIGRATION}`, () => {
  const statements = sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--") && l.trim().length > 0);

  it("only ADDs a guarded column on PlatformPost", () => {
    expect(statements).toHaveLength(1);
    const stmt = statements[0];
    expect(stmt).toContain('ALTER TABLE "PlatformPost"');
    expect(stmt).toContain('ADD COLUMN IF NOT EXISTS "permalinkUrl"');
    expect(stmt).toContain("TEXT");
  });

  it("is strictly additive (no destructive keywords)", () => {
    const upper = sql.toUpperCase();
    for (const keyword of ["DROP ", "RENAME ", "ALTER COLUMN", "DELETE ", "UPDATE "]) {
      expect(upper).not.toContain(keyword);
    }
  });

  it("is nullable — legacy rows must stay valid", () => {
    expect(statements[0]).not.toContain("NOT NULL");
    expect(statements[0].toUpperCase()).not.toContain("DEFAULT");
  });
});
