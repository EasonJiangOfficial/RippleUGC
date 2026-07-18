/**
 * PERMANENT SENTINEL — every table CREATEd by a migration AFTER the 2026-07-17
 * baseline MUST enable Row Level Security in the SAME migration.
 *
 * Why this exists (PR #898 S0): the catalog-driven RLS enablement in
 * 20260717000000_baseline runs its `pg_tables WHERE rowsecurity = false` scan
 * at ITS apply time. Prisma runs each migration exactly once, so any table
 * created by a LATER migration is NOT covered — it deploys with RLS DISABLED
 * and is exposed via the Supabase anon PostgREST API (Supabase re-raises the
 * CRITICAL `rls_disabled_in_public` alert; docs/SECURITY.md §"New tables MUST
 * get RLS"). The UsageMonthly metering table shipped without RLS in an earlier
 * revision of this very PR — this guard makes that class of miss impossible to
 * ship silently again.
 *
 * A post-baseline migration that CREATEs a table satisfies the guard when the
 * SAME migration.sql either:
 *   (a) enables RLS on that specific table inline
 *       (`ALTER TABLE ... "<Table>" ... ENABLE ROW LEVEL SECURITY`, directly or
 *        via an `EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',
 *        'public', '<Table>')`), OR
 *   (b) runs a catalog-driven re-scan block (`pg_tables ... rowsecurity` inside
 *       a `DO $$ ... ENABLE ROW LEVEL SECURITY ... $$`) that covers every table
 *       the DB is missing it on.
 *
 * STATIC read of migration.sql files — NOT a live migration run (so it needs no
 * database and runs in the ~65s unit suite). Lives in prisma/__tests__, NOT
 * prisma/migrations/__tests__ — `prisma migrate deploy` treats every directory
 * under prisma/migrations as a migration and fails with P3015 on a non-migration
 * folder.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";

const MIGRATIONS_DIR = path.resolve(__dirname, "..", "migrations");

/** Timestamp prefix of the squash baseline; only migrations STRICTLY after it are scanned. */
const BASELINE_PREFIX = "20260717000000";

/** Postgres/Prisma bookkeeping table — never a product table, never needs RLS. */
const IGNORED_TABLES = new Set(["_prisma_migrations"]);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Every migration directory strictly AFTER the baseline, in chronological order. */
function postBaselineMigrationDirs(): string[] {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    // Directory name is "<14-digit-timestamp>_<label>"; compare the numeric prefix.
    .filter((d) => /^\d{14}_/.test(d.name))
    .filter((d) => d.name.slice(0, 14) > BASELINE_PREFIX)
    .map((d) => d.name)
    .sort();
}

/** Extract every table name CREATEd in a migration (excluding bookkeeping tables). */
function createdTables(sql: string): string[] {
  const re = /CREATE TABLE (?:IF NOT EXISTS )?"([^"]+)"/gi;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) {
    if (!IGNORED_TABLES.has(m[1])) out.push(m[1]);
  }
  return out;
}

/** True when the migration runs a catalog-driven RLS re-scan (baseline-style). */
function hasCatalogRescan(sql: string): boolean {
  return /pg_tables[\s\S]*?rowsecurity/i.test(sql) && /ENABLE ROW LEVEL SECURITY/i.test(sql);
}

/**
 * True when the migration explicitly enables RLS on `table` — the table name
 * appears on the SAME statement as `ENABLE ROW LEVEL SECURITY` (no intervening
 * `;`), covering both the literal `ALTER TABLE "public"."<T>" ENABLE ROW LEVEL
 * SECURITY` form and the `EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL
 * SECURITY', 'public', '<T>')` form.
 */
function enablesRlsForTable(sql: string, table: string): boolean {
  const t = escapeRegExp(table);
  const before = new RegExp(`"${t}"[^;]*ENABLE ROW LEVEL SECURITY`, "i");
  const after = new RegExp(`ENABLE ROW LEVEL SECURITY[^;]*'${t}'`, "i");
  return before.test(sql) || after.test(sql);
}

describe("RLS new-table guard — every post-baseline CREATE TABLE enables RLS in its own migration", () => {
  const dirs = postBaselineMigrationDirs();

  it("finds at least the UsageMonthly metering migration to scan (guard is actually wired)", () => {
    // If this ever goes to zero, the guard silently protects nothing — fail loud.
    expect(dirs.length).toBeGreaterThan(0);
    expect(dirs).toContain("20260717010000_usage_monthly_metering");
  });

  for (const dir of dirs) {
    const sqlPath = path.join(MIGRATIONS_DIR, dir, "migration.sql");
    if (!existsSync(sqlPath)) continue;
    const sql = readFileSync(sqlPath, "utf8");
    const tables = createdTables(sql);
    const catalogRescan = hasCatalogRescan(sql);

    for (const table of tables) {
      it(`${dir}: "${table}" gets ENABLE ROW LEVEL SECURITY in the same migration`, () => {
        const guarded = catalogRescan || enablesRlsForTable(sql, table);
        expect(
          guarded,
          `Migration ${dir} CREATEs "${table}" but never enables Row Level Security on it ` +
            `(no inline ENABLE ROW LEVEL SECURITY for "${table}", and no catalog-driven ` +
            `pg_tables re-scan). New public tables MUST get RLS — see docs/SECURITY.md.`,
        ).toBe(true);
      });
    }
  }
});
