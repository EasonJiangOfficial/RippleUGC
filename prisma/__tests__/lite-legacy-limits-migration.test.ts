/**
 * Guard on the legacy Lite flag migration's SHAPE and PREDICATE.
 *
 * Owner, 2026-10-23, asked whether the existing Lite subscribers keep 3 UGC
 * deals and 40 posts a day or move to the new 1 / 5: "1. A" (keep). The file
 * runs once against production, so its predicate is asserted here against the
 * checked-in SQL. The QA-lane test `__tests__/qa/lite-legacy-limits-migration/`
 * runs the same file on Postgres, twice.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = "20261023120000_lite_legacy_limits";
const RAW = readFileSync(join(process.cwd(), "prisma", "migrations", DIR, "migration.sql"), "utf8");
const SQL = RAW.split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join(" ")
  .replace(/\s+/g, " ")
  .trim();
const SCHEMA = readFileSync(join(process.cwd(), "prisma", "schema.prisma"), "utf8");

describe("lite_legacy_limits — shape", () => {
  it("is one additive column and one UPDATE, nothing else", () => {
    const statements = SQL.split(";").map((s) => s.trim()).filter(Boolean);
    expect(statements).toEqual([
      'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "liteLegacyLimits" BOOLEAN NOT NULL DEFAULT false',
      'UPDATE "User" SET "liteLegacyLimits" = true WHERE "plan" = \'LITE\' AND "stripeSubscriptionId" IS NOT NULL AND "liteLegacyLimits" = false',
    ]);
    const upper = SQL.toUpperCase();
    for (const verb of ["DELETE ", "DROP ", "TRUNCATE", "INSERT ", "COMMIT", "ROLLBACK"]) {
      expect(upper).not.toContain(verb);
    }
  });

  it("the column defaults to false, so the DDL grandfathers nobody", () => {
    expect(SCHEMA).toMatch(/\n\s+liteLegacyLimits\s+Boolean\s+@default\(false\)\n/);
  });

  it("only ever sets true, and only on rows still false (a second run changes 0 rows)", () => {
    expect(SQL).toContain('SET "liteLegacyLimits" = true');
    expect(SQL).not.toContain('"liteLegacyLimits" = false,');
    expect(SQL).toMatch(/AND "liteLegacyLimits" = false;$/);
  });

  it("names the 2026-10-23 production count the predicate was measured against", () => {
    expect(RAW).toContain("22 users");
  });
});

describe("nothing in the app writes the flag", () => {
  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "__tests__") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full, out);
      else if (/\.(ts|tsx|mts)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full);
    }
    return out;
  }

  it("the only writer is this migration (a new Lite subscriber never gets it)", () => {
    const files = ["app", "lib", "components", "worker", "scripts"].flatMap((d) => walk(join(process.cwd(), d)));
    expect(files.length).toBeGreaterThan(500);
    const readers: string[] = [];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      if (!src.includes("liteLegacyLimits")) continue;
      readers.push(file);
      // A Prisma write names it inside `data: { ... }`; raw SQL assigns it.
      expect(src, file).not.toMatch(/data\s*:\s*\{[^}]*liteLegacyLimits/);
      expect(src, file).not.toMatch(/"liteLegacyLimits"\s*=/);
    }
    expect(readers.length).toBeGreaterThan(0);
  });
});
