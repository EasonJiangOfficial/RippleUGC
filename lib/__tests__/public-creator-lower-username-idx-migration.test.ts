/**
 * Migration guard for the PublicCreator (platform, lower(username))
 * expression index: the migration must be strictly ADDITIVE (one guarded
 * CREATE INDEX, no drops/renames/column changes) so drift-safe re-application
 * and parallel-branch ordering can never fail it, and it must actually be an
 * EXPRESSION index on lower("username") — an exact-case column index would
 * not serve case-insensitive handle lookups.
 * Pattern: lib/__tests__/platform-post-permalink-migration.test.ts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const MIGRATION = "20260708150000_public_creator_lower_username_idx";

const sql = readFileSync(
  join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"),
  "utf-8",
);

describe(`migration ${MIGRATION}`, () => {
  const statements = sql
    .split(";")
    .map((s) =>
      s
        .split("\n")
        .filter((l) => !l.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((s) => s.length > 0);

  it("contains exactly one guarded CREATE INDEX statement", () => {
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain(
      'CREATE INDEX IF NOT EXISTS "PublicCreator_platform_lower_username_idx"',
    );
    expect(statements[0]).toContain('ON "PublicCreator"');
  });

  it("is an EXPRESSION index on (platform, lower(username))", () => {
    expect(statements[0]).toContain('"platform"');
    expect(statements[0]).toContain('lower("username")');
  });

  it("is strictly additive (no destructive keywords)", () => {
    const upper = sql.toUpperCase();
    for (const keyword of [
      "DROP ",
      "RENAME ",
      "ALTER TABLE",
      "ALTER COLUMN",
      "DELETE ",
      "UPDATE ",
      "TRUNCATE",
    ]) {
      expect(upper).not.toContain(keyword);
    }
  });

  it("does not use CONCURRENTLY (migrations run inside a transaction)", () => {
    expect(sql.toUpperCase()).not.toContain("CONCURRENTLY");
  });
});
