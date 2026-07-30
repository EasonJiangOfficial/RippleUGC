/**
 * Guard: no migration may reference a table that only a LATER-SORTING migration
 * creates.
 *
 * WHY THIS EXISTS — the defect it was written against (2026-07-29):
 * `20260729164333_attach_org_resources` (PR #1166) added FKs REFERENCEing
 * "OrgResource", a table created by `20260729211016_org_resources` (PR #1165).
 * #1165 merged FIRST, so production applied them in the right real-time order and
 * looked fine — but 164333 sorts LEXICOGRAPHICALLY BEFORE 211016, and
 * `prisma migrate deploy` applies migrations in DIRECTORY-NAME order, not merge
 * order. The committed chain therefore could not replay from an empty database:
 *   - `prisma migrate deploy` from zero → P3018 / 42P01 relation "OrgResource"
 *     does not exist (and the failed row then P3009-blocks every later deploy);
 *   - `integration/global-setup.ts` bootstraps with that exact command, so the
 *     whole integration suite could not start;
 *   - every shadow-database operation failed with P3006 / P1014, so
 *     `prisma migrate dev` could not author ANY new migration, repo-wide.
 * Two PRs that are each individually correct can compose into this, and nothing
 * caught it. The existing guards cover stray directories (P3015) and RLS; NONE
 * covered apply-order. This one does.
 *
 * This is a STATIC parse of every migration.sql — it runs no database. It is
 * deliberately cheap so it can live in the default unit suite.
 *
 * NOTE: this test lives in prisma/__tests__, NOT prisma/migrations/__tests__ —
 * `prisma migrate deploy` treats EVERY directory under prisma/migrations as a
 * migration and fails the whole deploy with P3015 on any non-migration folder.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const MIG_ROOT = path.resolve(__dirname, "..", "migrations");

/** Migration directories in the order `prisma migrate deploy` applies them. */
function migrationDirsInApplyOrder(): string[] {
  return readdirSync(MIG_ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

/**
 * Strip block and line comments so prose in a comment ("we will ALTER TABLE Foo
 * later") can never be mistaken for a real statement.
 */
function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

/** Tables this migration creates, e.g. CREATE TABLE [IF NOT EXISTS] ["public".]"X" */
function tablesCreated(sql: string): Set<string> {
  const out = new Set<string>();
  for (const m of sql.matchAll(
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"public"\s*\.\s*)?"([^"]+)"/gi,
  )) {
    out.add(m[1]);
  }
  return out;
}

/**
 * Tables this migration requires to already exist, mapped to the clause that
 * needs them. Only statically-visible, double-quoted identifiers are collected;
 * `EXECUTE format('ALTER TABLE %I.%I ...')` inside a DO block is intentionally
 * NOT matched, since those are runtime-guarded by the surrounding PL/pgSQL.
 */
function tablesRequired(sql: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of sql.matchAll(/REFERENCES\s+(?:"public"\s*\.\s*)?"([^"]+)"/gi)) {
    out.set(m[1], `REFERENCES "${m[1]}"`);
  }
  for (const m of sql.matchAll(
    /ALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?(?:"public"\s*\.\s*)?"([^"]+)"/gi,
  )) {
    if (!out.has(m[1])) out.set(m[1], `ALTER TABLE "${m[1]}"`);
  }
  return out;
}

describe("prisma/migrations — apply-order integrity (lexicographic)", () => {
  it("no migration references a table that only a later-sorting migration creates", () => {
    const dirs = migrationDirsInApplyOrder();
    // Sanity: if this ever reads zero dirs the assertion below is vacuous.
    expect(dirs.length).toBeGreaterThan(0);

    const createdByEarlierOrSelf = new Set<string>();
    const violations: string[] = [];

    for (const dir of dirs) {
      const sql = stripSqlComments(
        readFileSync(path.join(MIG_ROOT, dir, "migration.sql"), "utf8"),
      );
      const creates = tablesCreated(sql);

      for (const [table, clause] of tablesRequired(sql)) {
        if (creates.has(table)) continue; // created in this same migration
        if (createdByEarlierOrSelf.has(table)) continue; // created earlier
        violations.push(
          `${dir}: ${clause} but no earlier-sorting migration CREATEs "${table}" — ` +
            `migrate deploy applies in DIRECTORY-NAME order, so this fails from an ` +
            `empty database with 42P01 (undefined_table)`,
        );
      }

      for (const t of creates) createdByEarlierOrSelf.add(t);
    }

    expect(violations, violations.join("\n")).toEqual([]);
  });

  it("the org-resources pair specifically sorts library-before-attach", () => {
    // Regression pin for the 2026-07-29 defect. The attach migration's FKs point at
    // "OrgResource", so its directory name MUST sort after the one that creates it.
    const dirs = migrationDirsInApplyOrder();
    // NB: "_attach_org_resources" also ends with "_org_resources", so the library
    // matcher must explicitly exclude the attach directory or it matches itself.
    const library = dirs.findIndex(
      (d) => d.endsWith("_org_resources") && !d.endsWith("_attach_org_resources"),
    );
    const attach = dirs.findIndex((d) => d.endsWith("_attach_org_resources"));
    expect(library, "no *_org_resources migration found").toBeGreaterThanOrEqual(0);
    expect(attach, "no *_attach_org_resources migration found").toBeGreaterThanOrEqual(0);
    expect(
      library,
      `${dirs[attach]} must sort AFTER ${dirs[library]} — it REFERENCEs "OrgResource"`,
    ).toBeLessThan(attach);
  });
});
