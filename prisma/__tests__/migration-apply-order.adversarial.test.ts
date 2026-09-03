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
 * EXTENDED — a SECOND, DIFFERENT defect it did NOT catch (2026-08-13, V2
 * branch, `feat/ripple-v2-hyper-credits`): the ordering check above only
 * tracks whether a REQUIRED table exists yet; it never tracked whether an
 * object being CREATED already exists. `20260803090000_discord_member_
 * provisioning` adds `User.discordUserId`/`discordLinkedAt` with
 * `IF NOT EXISTS`. `20260809140000_discord_user_link` (sorts and applies
 * AFTER it) added the SAME two columns plus their unique index
 * UNCONDITIONALLY. An empty-database replay of all 96 migrations hit
 * 20260803's guarded ADD COLUMN first (succeeds), then 20260809's unguarded
 * one failed with `42701 column "discordUserId" of relation "User" already
 * exists`. Found by replaying the full chain against a disposable Postgres —
 * `prisma migrate diff` does not catch this either, since it only diffs
 * schema *state*, not the *replay path* to get there. The "duplicate object"
 * check below (`no migration unconditionally re-creates a table, index, or
 * column an earlier migration already created`) closes that gap: it tracks
 * every CREATE TABLE / CREATE INDEX / ADD COLUMN across the whole chain and
 * flags any later, unguarded recreation of the same object.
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
  const guarded = tablesBehindAnExistenceGuard(sql);
  for (const m of sql.matchAll(
    /ALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?(?:"public"\s*\.\s*)?"([^"]+)"/gi,
  )) {
    // An ALTER that only ever runs when the table is already there cannot raise
    // 42P01, so it is not a REQUIREMENT on apply order — see below.
    if (guarded.has(m[1])) continue;
    if (!out.has(m[1])) out.set(m[1], `ALTER TABLE "${m[1]}"`);
  }
  return out;
}

/**
 * Tables this migration explicitly tests for EXISTENCE before touching, via a
 * `DO $$ ... IF EXISTS (SELECT 1 FROM information_schema.tables ... table_name =
 * 'X') ... $$` block.
 *
 * ⚠️ WHY THIS EXEMPTION EXISTS, AND WHY IT IS NARROW.
 * `20260730005000_repair_editor_profile_and_batch_operation_shape` deliberately
 * sorts BEFORE the migrations that CREATE "EditorProfile" and "BatchOperation":
 * its whole job is to reconcile the SHAPE those tables already have ON
 * PRODUCTION, ahead of a pending index that needs the columns. On an empty
 * database the tables do not exist yet at that point, which is exactly why every
 * ALTER in it sits inside one of these guards and the file is a complete no-op
 * from zero.
 *
 * Without this, the check above reports a 42P01 that provably does not happen:
 * `integration/migration-chain-replay.integration.test.ts` replays the whole
 * chain from an EMPTY database against a real Postgres and it applies clean. A
 * heuristic that contradicts an executed replay is the thing that is wrong, so
 * the heuristic is what gets fixed — the migration is not weakened to satisfy it.
 *
 * The exemption is keyed on the table NAME the guard itself mentions, so a DO
 * block that checks for table X and then alters table Y still reports Y. Only
 * `information_schema.tables` is recognised — `to_regclass` guards elsewhere in
 * the chain are for CONSTRAINTS on tables that already exist by then, and are
 * deliberately left subject to the ordering check.
 */
function tablesBehindAnExistenceGuard(sql: string): Set<string> {
  const out = new Set<string>();
  for (const block of sql.matchAll(/DO\s+\$\$([\s\S]*?)\$\$/gi)) {
    const body = block[1];
    if (!/information_schema\.tables/i.test(body)) continue;
    for (const m of body.matchAll(/table_name\s*=\s*'([^']+)'/gi)) {
      // Only if this block's ALTERs actually target the guarded table.
      const altersIt = new RegExp(
        `ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:IF\\s+EXISTS\\s+)?(?:"public"\\s*\\.\\s*)?"${m[1]}"`,
        "i",
      ).test(body);
      if (altersIt) out.add(m[1]);
    }
  }
  return out;
}

/**
 * Objects this migration CREATEs, each tagged with whether the creating
 * statement was idempotence-guarded (`IF NOT EXISTS`). Covers the three
 * shapes seen in this repo's migrations: `CREATE TABLE`, `CREATE [UNIQUE]
 * INDEX`, and `ALTER TABLE ... ADD COLUMN` (including a single ALTER TABLE
 * statement that lists several ADD COLUMN clauses across multiple lines —
 * Prisma's own generator writes it that way, so "current table" is tracked
 * line by line rather than assuming one clause per statement).
 */
function objectsCreated(
  sql: string,
): { kind: "table" | "index" | "column"; name: string; guarded: boolean }[] {
  const out: { kind: "table" | "index" | "column"; name: string; guarded: boolean }[] = [];

  for (const m of sql.matchAll(
    /CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?(?:"public"\s*\.\s*)?"([^"]+)"/gi,
  )) {
    out.push({ kind: "table", name: m[2], guarded: !!m[1] });
  }

  for (const m of sql.matchAll(
    /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(IF\s+NOT\s+EXISTS\s+)?"([^"]+)"\s+ON/gi,
  )) {
    out.push({ kind: "index", name: m[2], guarded: !!m[1] });
  }

  let currentTable: string | null = null;
  for (const line of sql.split("\n")) {
    const alterMatch = line.match(
      /ALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?(?:"public"\s*\.\s*)?"([^"]+)"/i,
    );
    if (alterMatch) currentTable = alterMatch[1];
    if (!currentTable) continue;
    for (const m of line.matchAll(/ADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?"([^"]+)"/gi)) {
      out.push({ kind: "column", name: `${currentTable}.${m[2]}`, guarded: !!m[1] });
    }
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

  it("no migration unconditionally re-creates a table, index, or column an earlier migration already created", () => {
    // Regression guard for the 2026-08-13 defect (see file header): an object
    // (table / index / column) created twice across the chain, where the
    // SECOND creation is not IF-NOT-EXISTS-guarded, fails an empty-database
    // replay with "already exists" (42P07 / 42701 / 42P... class errors) even
    // though every individual migration is independently well-formed.
    const dirs = migrationDirsInApplyOrder();
    const createdBy = new Map<string, string>(); // "kind:name" -> dir that first created it
    const violations: string[] = [];

    for (const dir of dirs) {
      const sql = stripSqlComments(
        readFileSync(path.join(MIG_ROOT, dir, "migration.sql"), "utf8"),
      );

      for (const obj of objectsCreated(sql)) {
        const key = `${obj.kind}:${obj.name}`;
        const earlierDir = createdBy.get(key);
        if (earlierDir && !obj.guarded) {
          violations.push(
            `${dir}: unconditionally (re)creates ${obj.kind} "${obj.name}", already created by ` +
              `${earlierDir} — an empty-database replay fails with "already exists" unless this ` +
              `statement uses IF NOT EXISTS`,
          );
        }
        if (!createdBy.has(key)) createdBy.set(key, dir);
      }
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
