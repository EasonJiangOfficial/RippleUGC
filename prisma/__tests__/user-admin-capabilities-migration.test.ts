/**
 * The scoped-admin capability column: schema + migration.
 *
 * ⛔ THE ONE PROPERTY THAT PROTECTS EVERY EXISTING ADMIN: the column is
 * ADDITIVE with an EMPTY default and NO backfill. A full admin is still
 * `adminRole = 'ADMIN'` and the full-admin code path never reads this column,
 * so nothing an operator has to remember to run stands between the deploy and
 * an admin keeping their access.
 *
 * Replay proof (run by hand against the disposable Postgres on 5459, database
 * `adcap_probe`, 2026-08-27):
 *   · `prisma migrate deploy` from an EMPTY database  → exit 0
 *   · `prisma migrate deploy` a SECOND time           → exit 0 (idempotent)
 *   · `prisma migrate diff --exit-code`               → nothing new beyond the
 *     one known-permanent item (a 64-char FK name Postgres truncates on
 *     EscrowMaturityReservationReleaseEvent)
 *   · a fresh row reads `adminRole = USER`, `adminCapabilities = {}`
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const ROOT = process.cwd();
const MIGRATION = join(
  ROOT,
  "prisma/migrations/20260827090000_user_admin_capabilities/migration.sql",
);
const sql = readFileSync(MIGRATION, "utf8");
const schema = readFileSync(join(ROOT, "prisma/schema.prisma"), "utf8");
/** The migration with comments removed — the statements, and nothing else. */
const code = sql.replace(/--.*$/gm, "");

describe("the migration", () => {
  it("adds the column idempotently, so the chain replays and re-runs safely", () => {
    expect(sql).toMatch(
      /ALTER TABLE "User"\s+ADD COLUMN IF NOT EXISTS "adminCapabilities" TEXT\[\]/i,
    );
  });

  it("defaults to an EMPTY array and is NOT NULL", () => {
    expect(sql).toMatch(/NOT NULL/i);
    expect(sql).toMatch(/DEFAULT ARRAY\[\]::TEXT\[\]/i);
  });

  it("is ADDITIVE ONLY — no DROP, no retype, no backfill of existing admins", () => {
    // Comments stripped: the docblock in the file legitimately mentions
    // `adminRole = 'ADMIN'` while explaining why nothing writes it.
    const sql = code;
    expect(sql).not.toMatch(/\bDROP\b/i);
    expect(sql).not.toMatch(/\bALTER COLUMN\b/i);
    expect(sql).not.toMatch(/\bUPDATE\b/i);
    // ⛔ A backfill would be the thing that could take an admin's access away.
    expect(sql).not.toMatch(/adminRole\s*=/i);
  });

  it("touches nothing but the one column", () => {
    const statements = sql
      .split(";")
      .map((s) => s.replace(/--.*$/gm, "").trim())
      .filter(Boolean);
    expect(statements).toHaveLength(1);
  });
});

describe("the schema", () => {
  it("declares the column with the same empty default", () => {
    expect(schema).toMatch(/adminCapabilities\s+String\[\]\s+@default\(\[\]\)/);
  });

  it("adds NO new UserRole member — a scoped admin is derived from the list", () => {
    const enumBlock = schema.slice(
      schema.indexOf("enum UserRole {"),
      schema.indexOf("}", schema.indexOf("enum UserRole {")),
    );
    expect(enumBlock).toContain("USER");
    expect(enumBlock).toContain("ADMIN");
    expect(enumBlock).toContain("REVIEWER");
    expect(enumBlock).not.toMatch(/SCOPED|PARTNER/);
  });

  it("leaves adminRole exactly as it was, defaulting to USER", () => {
    expect(schema).toMatch(/adminRole\s+UserRole\s+@default\(USER\)/);
  });
});
