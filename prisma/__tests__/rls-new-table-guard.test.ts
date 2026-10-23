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

/**
 * ⚠️ EXECUTABLE SQL ONLY — comments stripped.
 *
 * 2026-08-13: this guard was passing THREE migrations on their PROSE. Every
 * RLS block in this tree is introduced by a comment that explains the mechanism
 * — "the catalog-wide enablement ran its `pg_tables WHERE rowsecurity = false`
 * scan at ITS apply time" — and that sentence alone satisfied both halves of
 * `hasCatalogRescan` below. Deleting the entire `DO $$ … ENABLE ROW LEVEL
 * SECURITY … $$` block from
 * 20260811120000_editor_payout_destination_and_withdrawal_requests,
 * 20260812120000_editor_tax_forms or 20260813120000_admin_account_connection
 * left this suite GREEN: the comment describing the guard was standing in for
 * the guard. Mutation-verified in both directions before and after this change.
 *
 * The same failure mode this file's own docblock warns about, one level up: a
 * source-scanning sentinel must read what the DATABASE will execute, never what
 * the file says about itself.
 */
function executableSql(sql: string): string {
  // Line comments only; no migration in this tree uses block comments. A `--`
  // inside a string literal would over-strip, but no migration here has one,
  // and over-stripping can only make this guard STRICTER (fail closed).
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

/** True when the migration runs a catalog-driven RLS re-scan (baseline-style). */
function hasCatalogRescan(sql: string): boolean {
  const exe = executableSql(sql);
  return /pg_tables[\s\S]*?rowsecurity/i.test(exe) && /ENABLE ROW LEVEL SECURITY/i.test(exe);
}

/**
 * True when the migration explicitly enables RLS on `table` — the table name
 * appears on the SAME statement as `ENABLE ROW LEVEL SECURITY` (no intervening
 * `;`), covering both the literal `ALTER TABLE "public"."<T>" ENABLE ROW LEVEL
 * SECURITY` form and the `EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL
 * SECURITY', 'public', '<T>')` form.
 */
function enablesRlsForTable(sql: string, table: string): boolean {
  const exe = executableSql(sql);
  const t = escapeRegExp(table);
  const before = new RegExp(`"${t}"[^;]*ENABLE ROW LEVEL SECURITY`, "i");
  const after = new RegExp(`ENABLE ROW LEVEL SECURITY[^;]*'${t}'`, "i");
  if (before.test(exe) || after.test(exe)) return true;

  // ── The FOREACH idiom, which the two forms above cannot see ──────────────
  // Every recent migration writes RLS as:
  //     FOREACH t IN ARRAY ARRAY['EditorTaxForm', 'EditorTaxFormAccess'] LOOP
  //       EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', t);
  // The table name is in the ARRAY literal and the ENABLE is in a `format()`
  // over a LOOP VARIABLE, several statements away — so neither regex matches,
  // and until the comment-stripping fix above these migrations were passing
  // ONLY via `hasCatalogRescan` reading their explanatory prose. Recognising
  // the idiom is what makes the check real rather than incidental.
  const loop = new RegExp(
    `FOREACH\\s+(\\w+)\\s+IN\\s+ARRAY\\s+ARRAY\\[([^\\]]*)\\]([\\s\\S]*?)END LOOP`,
    "gi",
  );
  for (const m of exe.matchAll(loop)) {
    const [, loopVar, arrayLiteral, body] = m;
    const names = [...arrayLiteral.matchAll(/'([^']+)'/g)].map((x) => x[1]);
    if (!names.includes(table)) continue;
    const enables = new RegExp(
      `ENABLE ROW LEVEL SECURITY[^;]*,\\s*${escapeRegExp(loopVar)}\\s*\\)`,
      "i",
    );
    if (enables.test(body)) return true;
  }
  return false;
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
