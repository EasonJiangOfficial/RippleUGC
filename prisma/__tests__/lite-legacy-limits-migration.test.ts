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

const DIR = "20261029000300_lite_legacy_limits";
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
      'UPDATE "User" SET "liteLegacyLimits" = true WHERE "plan" = \'LITE\' AND "stripeSubscriptionId" LIKE \'sub\\_%\' AND "liteLegacyLimits" = false',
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

// Moved 2026-10-23 (review M1): the app now CLEARS the flag when the price
// leaves the old Lite price, so "no app writer" became "the app only ever
// clears it, and only lib/stripe/lite-legacy.ts sets it, from an old Lite id".
describe("the app only clears the flag; only an old Lite price id sets it", () => {
  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "__tests__") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full, out);
      else if (/\.(ts|tsx|mts)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full);
    }
    return out;
  }

  it("every Prisma write of it is `false` or the price rule, and no raw SQL assigns it", () => {
    const files = ["app", "lib", "components", "worker", "scripts"].flatMap((d) => walk(join(process.cwd(), d)));
    expect(files.length).toBeGreaterThan(500);
    const writers: string[] = [];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      if (!src.includes("liteLegacyLimits")) continue;
      for (const m of src.matchAll(/data\s*:\s*\{[^}]*?liteLegacyLimits\s*:\s*([A-Za-z]+)/g)) {
        expect(m[1], file).toBe("false");
      }
      expect(src, file).not.toMatch(/"liteLegacyLimits"\s*=/);
      if (src.includes("liteLegacyLimitsWrite(")) writers.push(file.slice(process.cwd().length + 1));
    }
    // The webhook, the Stripe sync and the in-place plan change: the three paths that write a price id.
    expect(writers.sort()).toEqual([
      "app/api/stripe/webhook/route.ts",
      "lib/plan.ts",
      "lib/stripe/lite-legacy.ts",
      "lib/stripe/live-plan-change.ts",
    ]);
  });

  it("the only `true` is the old-Lite-price branch", () => {
    const src = readFileSync(join(process.cwd(), "lib", "stripe", "lite-legacy.ts"), "utf8");
    expect(src.match(/liteLegacyLimits: true/g)).toHaveLength(1);
    expect(src).toMatch(/nextPlan === "LITE" && legacyLitePriceIds\(\)\.includes\(nextPriceId\)\) \{\s*return \{ liteLegacyLimits: true \}/);
  });
});

// Review M2 (2026-10-23): the env is read at build time, so a deploy of the OLD
// code after the sold Lite vars are repointed sells $29 Lite under 3 / 40, and
// the migration then grandfathers those buyers. The runbook must order it.
describe("the runbook orders the Lite env change around the merge", () => {
  const RUNBOOK = readFileSync(join(process.cwd(), "docs", "V2-DEPLOY-RUNBOOK.md"), "utf8");
  const section = RUNBOOK.slice(RUNBOOK.indexOf("`20261029000300_lite_legacy_limits` is additive"));
  const order = section.slice(0, section.indexOf("`20261022120000_discord_trending_feed_one_per_org`"));

  it("sets the old ids in the CSV name the pre-merge code reads, BEFORE the repoint", () => {
    const csv = order.indexOf("`STRIPE_PRICE_LEGACY_LITE` (CSV)");
    const repoint = order.indexOf("repoint `STRIPE_LITE_PRICE_MONTHLY`");
    expect(csv).toBeGreaterThan(0);
    expect(repoint).toBeGreaterThan(csv);
    expect(order).toContain("Merge no other PR to main between the repoint and this change's");
  });

  it("reconciles the flag against the real price after the deploy, both directions", () => {
    expect(order).toMatch(/UPDATE "User" SET "liteLegacyLimits" = true\s+WHERE "plan" = 'LITE' AND "stripePriceId" IN \('<old \$49 id>'/);
    expect(order).toMatch(/UPDATE "User" SET "liteLegacyLimits" = false WHERE "plan" = 'LITE' AND "stripePriceId" IN \('<new \$29 id>'/);
  });
});
