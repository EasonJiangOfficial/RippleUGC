/**
 * lib/editor/__tests__/earning-forfeit-schema-consistency.test.ts
 *
 * THE FORFEIT MECHANISM IS SPELLED OUT IN THREE PLACES. THEY MUST AGREE.
 *
 * The application constants (`EDITOR_EARNING_STATUS_FORFEITED`,
 * `EDITOR_FORFEIT_REASON`), the Prisma model, and the SQL migration each state
 * part of the same rule, and NONE of them can read the others at runtime — a
 * CHECK constraint cannot call TypeScript, and a migration is FROZEN once
 * applied. So the right answer is literals in each and a test that they agree,
 * exactly as `withdrawal-schema-consistency.test.ts` does for the withdrawal
 * floor.
 *
 * ⚠️ TWO OF THESE FACTS ARE INVISIBLE TO PRISMA, WHICH IS THE REAL REASON THIS
 * FILE EXISTS:
 *
 *   1. THE PARTIAL UNIQUE. `EditorEarning_editRequestId_live_key` is
 *      `UNIQUE(editRequestId) WHERE forfeitedAt IS NULL`. Prisma cannot express
 *      a partial index, so it lives ONLY in SQL and `prisma validate` will never
 *      notice if it is deleted. It is the single constraint the whole pay
 *      lifecycle rests on: without it a forfeited accrual blocks the next
 *      editor's, and the replacement works for free.
 *   2. THE ABSENCE OF `@unique`. Putting a plain `@unique` back on
 *      `editRequestId` in schema.prisma would be silently accepted by Prisma,
 *      would generate cleanly, and would re-arm that exact defect. Nothing else
 *      in the suite would go red — the fake would keep passing, because the
 *      fake models the PARTIAL rule.
 *
 * ⚠️ THE MIGRATION IS *WRITTEN, NOT APPLIED* (no database in this worktree), so
 * this reads the SQL statically — the same discipline as
 * prisma/__tests__/rls-new-table-guard.test.ts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  EDITOR_EARNING_STATUS_FORFEITED,
  EDITOR_EARNING_STATUS_RECORDED,
  EDITOR_FORFEIT_REASON,
  LIVE_EARNING_WHERE,
} from "../earnings";

const PRISMA_DIR = path.resolve(__dirname, "..", "..", "..", "prisma");
const MIGRATIONS_DIR = path.join(PRISMA_DIR, "migrations");

/**
 * Located by LABEL, not by timestamp — a re-timestamp during review must not
 * make this guard silently scan nothing.
 */
function forfeitMigrationSql(): string {
  const dir = readdirSync(MIGRATIONS_DIR).find((name) =>
    name.includes("editor_earning_forfeit"),
  );
  if (!dir) throw new Error("the editor-earning-forfeit migration is missing");
  return readFileSync(path.join(MIGRATIONS_DIR, dir, "migration.sql"), "utf8");
}

/**
 * ⚠️ STRIP `--` COMMENTS BEFORE MATCHING. This migration's header explains at
 * length what it drops and why — and a naive text search flags that prose as
 * the very thing it warns about. (That exact bug has bitten this repo four
 * times; `payout.test.ts`, `payout-write-ownership.test.ts` and
 * `withdrawal-schema-consistency.test.ts` all strip comments for this reason.)
 */
function statements(): string {
  return forfeitMigrationSql().replace(/^\s*--.*$/gm, "");
}

function schema(): string {
  return readFileSync(path.join(PRISMA_DIR, "schema.prisma"), "utf8");
}

/** Just the `model EditorEarning { ... }` block. */
function editorEarningModel(): string {
  const src = schema();
  const start = src.indexOf("model EditorEarning {");
  expect(start, "model EditorEarning is missing from schema.prisma").toBeGreaterThan(-1);
  const end = src.indexOf("\n}", start);
  return src.slice(start, end);
}

describe("the status set agrees between code, schema and SQL", () => {
  it("the SQL CHECK admits exactly RECORDED | PAID | FAILED | FORFEITED", () => {
    const sql = statements();
    expect(sql).toContain('ADD CONSTRAINT "EditorEarning_status_allowed"');
    const check = sql.match(/EditorEarning_status_allowed"\s*\n?\s*CHECK \("status" IN \(([^)]*)\)\)/);
    expect(check, "could not find the widened status CHECK").not.toBeNull();
    const values = check![1]
      .split(",")
      .map((v) => v.trim().replace(/'/g, ""))
      .sort();
    expect(values).toEqual(["FAILED", "FORFEITED", "PAID", "RECORDED"]);
  });

  it("the constants the application writes are inside that set", () => {
    const sql = statements();
    expect(sql).toContain(`'${EDITOR_EARNING_STATUS_RECORDED}'`);
    expect(sql).toContain(`'${EDITOR_EARNING_STATUS_FORFEITED}'`);
  });

  it("the live-earning predicate excludes exactly the forfeited status", () => {
    // The single definition every money read shares. If it ever became
    // `{ equals: "RECORDED" }` a PAID job would vanish from the editor's own
    // lifetime total the day payouts switch on.
    expect(LIVE_EARNING_WHERE).toEqual({
      status: { not: EDITOR_EARNING_STATUS_FORFEITED },
    });
  });
});

describe("the forfeit reason set agrees between code and SQL", () => {
  it("every EDITOR_FORFEIT_REASON is admitted by the CHECK", () => {
    const sql = statements();
    const check = sql.match(
      /EditorEarning_forfeitReason_allowed"\s*\n?\s*CHECK \(([\s\S]*?)\);/,
    );
    expect(check, "could not find the forfeit-reason CHECK").not.toBeNull();
    for (const reason of Object.values(EDITOR_FORFEIT_REASON)) {
      expect(
        check![1],
        `'${reason}' is written by lib/editor/earnings.ts but the DB CHECK would reject it`,
      ).toContain(`'${reason}'`);
    }
  });

  it("the CHECK admits NOTHING the code cannot write", () => {
    // The other direction: a value allowed by the database that no constant
    // produces is a value some future raw-SQL script will quietly start using.
    const sql = statements();
    const check = sql.match(
      /EditorEarning_forfeitReason_allowed"\s*\n?\s*CHECK \(([\s\S]*?)\);/,
    )![1];
    const admitted = [...check.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).sort();
    expect(admitted).toEqual([...Object.values(EDITOR_FORFEIT_REASON)].sort());
  });
});

describe("⚠️ the constraints Prisma cannot see", () => {
  it("the PARTIAL unique index exists, keyed on forfeitedAt IS NULL", () => {
    const sql = statements();
    expect(
      sql,
      "EditorEarning_editRequestId_live_key is missing — without it a forfeited " +
        "accrual blocks the next editor's, and the replacement works for free.",
    ).toContain('"EditorEarning_editRequestId_live_key"');
    // The PREDICATE is the whole point. A non-partial unique with this name
    // would be the old, broken constraint wearing a new label.
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS "EditorEarning_editRequestId_live_key"\s*\n\s*ON "EditorEarning" \("editRequestId"\)\s*\n\s*WHERE "forfeitedAt" IS NULL;/,
    );
  });

  it("it is created BEFORE the old plain unique is dropped", () => {
    // Dropping first would open a window in which two live accruals could be
    // inserted. Order is the only thing that closes it.
    const sql = statements();
    const created = sql.indexOf('"EditorEarning_editRequestId_live_key"');
    const dropped = sql.indexOf('DROP INDEX IF EXISTS "EditorEarning_editRequestId_key"');
    expect(created).toBeGreaterThan(-1);
    expect(dropped).toBeGreaterThan(-1);
    expect(
      created,
      "the replacement unique must be created before the old one is dropped",
    ).toBeLessThan(dropped);
  });

  it("⛔ schema.prisma does NOT carry a plain @unique on editRequestId", () => {
    // THE SILENT REGRESSION. Restoring `@unique` here generates cleanly, keeps
    // `prisma validate` happy, and re-arms the double-claim defect — and no
    // other test in the suite would notice, because the fake models the PARTIAL
    // rule. This is the only thing standing in the way.
    const model = editorEarningModel();
    const line = model
      .split("\n")
      .find((l) => /^\s*editRequestId\s+String/.test(l));
    expect(line, "editRequestId is missing from model EditorEarning").toBeTruthy();
    expect(
      line,
      "editRequestId must NOT be @unique — the uniqueness is the PARTIAL index " +
        "(WHERE forfeitedAt IS NULL). A plain @unique blocks a replacement " +
        "editor's accrual and makes them work for nothing.",
    ).not.toContain("@unique");
  });

  it("the back-relation is one-to-many, because a request really can have several", () => {
    // `earning EditorEarning?` cannot represent a job two editors worked on,
    // which is exactly the shape pay-on-claim creates.
    const src = schema();
    expect(src).toContain("earnings EditorEarning[]");
    expect(src).not.toMatch(/^\s*earning\s+EditorEarning\?/m);
  });

  it("the forfeit stamps and the status cannot be written apart", () => {
    const sql = statements();
    expect(sql).toContain('"EditorEarning_forfeit_coherent"');
    // Both directions of the equivalence, for BOTH stamp columns.
    expect(sql).toMatch(/\("status" = 'FORFEITED'\) = \("forfeitedAt" IS NOT NULL\)/);
    expect(sql).toMatch(/\("status" = 'FORFEITED'\) = \("forfeitReason" IS NOT NULL\)/);
  });

  it("⛔ a PAID-OUT accrual can never be forfeited, at the DATABASE level", () => {
    // The application refuses it too (the forfeit CAS is guarded on RECORDED),
    // but money that has left must not depend on application code to stay gone.
    const sql = statements();
    expect(sql).toContain('"EditorEarning_forfeit_never_paid"');
    expect(sql).toMatch(
      /CHECK \(NOT \("status" = 'FORFEITED' AND "payoutProviderId" IS NOT NULL\)\)/,
    );
  });

  it("the accrual is never DELETED — the FK stays RESTRICT and nothing drops rows", () => {
    const sql = statements();
    expect(sql).not.toMatch(/DELETE\s+FROM\s+"EditorEarning"/i);
    expect(sql).not.toMatch(/DROP\s+TABLE[^;]*"EditorEarning"/i);
    // The RESTRICT itself lives in the original migration and in schema.prisma;
    // assert this one did not quietly relax it.
    expect(sql).not.toMatch(/EditorEarning_editRequestId_fkey/);
    expect(editorEarningModel()).toContain("onDelete: Restrict");
  });
});
