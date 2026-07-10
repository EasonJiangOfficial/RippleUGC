/**
 * Static content guard for the Daily Discord digest default-ON migration.
 *
 * Owner directive (2026-07-10): flip BrandMembership.discordDigestEnabled's
 * default to true AND backfill every existing row. This is a STATIC read of
 * the migration.sql file, not a live migration run — it only proves the SQL
 * contains both the default-change and the backfill UPDATE, not that
 * `prisma migrate deploy` actually succeeds against a real database.
 *
 * NOTE: lives in prisma/__tests__, NOT prisma/migrations/__tests__ —
 * `prisma migrate deploy` treats every directory under prisma/migrations as
 * a migration and fails the whole deploy (P3015) on any non-migration
 * folder (see prisma/__tests__/edit-break-migration.adversarial.test.ts).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const MIG_DIR = path.resolve(
  __dirname,
  "..",
  "migrations",
  "20260710090000_discord_digest_default_on",
);
const sql = readFileSync(path.join(MIG_DIR, "migration.sql"), "utf8");
const ddl = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");
const upper = ddl.toUpperCase();

describe("Discord digest default-ON migration", () => {
  it("changes BrandMembership.discordDigestEnabled's DEFAULT to true", () => {
    expect(upper).toMatch(
      /ALTER\s+TABLE\s+"BRANDMEMBERSHIP"[\s\S]*?ALTER\s+COLUMN\s+"DISCORDDIGESTENABLED"\s+SET\s+DEFAULT\s+TRUE/,
    );
  });

  it("backfills EVERY existing BrandMembership row to true (unconditional UPDATE, no WHERE clause)", () => {
    const updateMatch = ddl.match(
      /UPDATE\s+"BrandMembership"\s+SET\s+"discordDigestEnabled"\s*=\s*true\s*;/i,
    );
    expect(updateMatch).not.toBeNull();
  });

  it("contains NO destructive DDL (this is additive/default-only, same shape as 20260523_pro_refresh_cap_3)", () => {
    expect(upper).not.toMatch(/DROP\s+TABLE/);
    expect(upper).not.toMatch(/DROP\s+COLUMN/);
    expect(upper).not.toMatch(/RENAME/);
    expect(upper).not.toMatch(/DROP\s+DEFAULT/);
  });

  it("the schema.prisma default matches the migration (both say true)", () => {
    const schema = readFileSync(
      path.resolve(__dirname, "..", "schema.prisma"),
      "utf8",
    );
    expect(schema).toMatch(
      /discordDigestEnabled\s+Boolean\s+@default\(true\)/,
    );
  });
});
