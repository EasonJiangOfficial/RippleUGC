/**
 * `SiteSettings.paypalAllSendsEnabled` — the schema and migration must both
 * seed the PayPal emergency stop DISENGAGED.
 *
 * The runtime tests (lib/__tests__/site-settings-paypal-kill-switch.test.ts,
 * app/api/brand/maturity-payments/[id]/payout/paypal/__tests__/route.kill-switch.test.ts)
 * prove the code allows by default given a row. They cannot see the two places
 * that DECIDE what a real row contains — the schema `@default` and the
 * migration's `ADD COLUMN ... DEFAULT`. If either is written fail-closed to
 * match its neighbours on this model (every OTHER payout switch here is seeded
 * OFF), applying the migration would HALT every PayPal payout in production on
 * deploy, which is precisely the regression the owner ruled out. Nothing else
 * in the suite would catch it, because the runtime tests supply their own rows.
 *
 * Static read of the checked-in files — no database.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const PRISMA_DIR = path.resolve(__dirname, "..");
const SCHEMA = readFileSync(path.join(PRISMA_DIR, "schema.prisma"), "utf8");

/** The one migration that introduces the column. */
function killSwitchMigrationSql(): string {
  const dirs = readdirSync(path.join(PRISMA_DIR, "migrations"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const matches = dirs.filter((name) => {
    const file = path.join(PRISMA_DIR, "migrations", name, "migration.sql");
    try {
      return readFileSync(file, "utf8").includes("paypalAllSendsEnabled");
    } catch {
      return false;
    }
  });
  expect(matches).toHaveLength(1);
  return readFileSync(
    path.join(PRISMA_DIR, "migrations", matches[0], "migration.sql"),
    "utf8",
  );
}

describe("the PayPal emergency stop ships DISENGAGED", () => {
  it("the Prisma schema defaults the column to TRUE (sends allowed)", () => {
    const field = SCHEMA.split("\n").find((l) => l.includes("paypalAllSendsEnabled"));
    expect(field).toBeDefined();
    expect(field).toMatch(/Boolean\s+@default\(true\)/);
  });

  it("the migration adds the column NOT NULL DEFAULT true, so existing rows are backfilled ALLOWING", () => {
    const sql = killSwitchMigrationSql();
    expect(sql).toMatch(
      /ADD COLUMN\s+"paypalAllSendsEnabled"\s+BOOLEAN\s+NOT NULL\s+DEFAULT\s+true/i,
    );
    // A NOT NULL add without a DEFAULT would fail outright on a non-empty
    // table; a DEFAULT false would apply the brake to the live singleton.
    expect(sql).not.toMatch(/"paypalAllSendsEnabled"[^;]*DEFAULT\s+false/i);
  });

  it("the migration never SETs the seeded singleton to false", () => {
    const sql = killSwitchMigrationSql();
    const updates = sql
      .split(";")
      .filter((stmt) => /UPDATE\s+"SiteSettings"/i.test(stmt))
      .filter((stmt) => /paypalAllSendsEnabled/i.test(stmt));
    for (const stmt of updates) {
      expect(stmt).toMatch(/"paypalAllSendsEnabled"\s*=\s*true/i);
    }
  });

  it("adds NO table, so the post-baseline RLS guard has nothing to enforce here", () => {
    // Documents why this migration carries no RLS block: "SiteSettings"
    // predates the 20260717000000 baseline and already has RLS enabled; the
    // guard (prisma/__tests__/rls-new-table-guard.test.ts) only fires on
    // CREATE TABLE. If this migration ever grows one, it needs RLS too.
    // Same shape the guard itself matches on (a QUOTED table name), so this
    // stays in step with it and is not tripped by the word appearing in a
    // `--` comment.
    expect(killSwitchMigrationSql()).not.toMatch(
      /CREATE TABLE (?:IF NOT EXISTS )?"[^"]+"/i,
    );
  });
});
