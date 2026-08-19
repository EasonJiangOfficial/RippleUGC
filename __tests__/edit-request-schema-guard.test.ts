/**
 * Guard: the editing-request schema stays ADDITIVE and stays MONEY-FREE.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * The EditRequest family was ported from the V2 branch, which is ~900 commits
 * ahead of production and where these same models sit next to a credit ledger,
 * an editor-earnings table and a marketplace. Two properties had to be true on
 * the way over, and neither is self-evident from reading a 260-line schema
 * block:
 *
 *   1. THE MIGRATION IS STRICTLY ADDITIVE. It may only create new tables,
 *      indexes and constraints. A DROP, a TRUNCATE, or an ALTER against a
 *      table that already holds production rows is the failure mode this file
 *      exists to catch, because the damage lands at deploy time on live data
 *      and cannot be undone by reverting the commit.
 *
 *   2. NOT ONE CREDIT, PAY, EARNINGS OR MARKETPLACE COLUMN CROSSED. The V2
 *      original charges 4 credits at submit, mirrors the charge on
 *      `creditsCharged`, stamps `refundedAt` and `trialSubsidised`, and
 *      relates to `EditorEarning`. All of that was cut. Re-adding any of it by
 *      copying another field over from V2 would drag a whole unreleased
 *      billing surface onto production one column at a time.
 *
 * ═══ WHAT IS DELIBERATELY NOT ASSERTED ═════════════════════════════════════
 * The exact column list. Adding a nullable column to EditRequest later is
 * ordinary work and this test should not stand in its way. The invariants are
 * "touches no pre-existing table" and "carries no money", not "is frozen".
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const MIGRATION = join(
  ROOT,
  "prisma/migrations/20260819120000_edit_requests/migration.sql",
);
const SCHEMA = join(ROOT, "prisma/schema.prisma");

/** The four tables this migration is allowed to touch. */
const NEW_TABLES = [
  "EditRequest",
  "EditRequestAsset",
  "EditRequestRevision",
  "EditRequestIssue",
];

/** Strip `--` comments so prose about DROP does not read as a DROP. */
function statements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}

describe("edit-request migration is strictly additive", () => {
  const sql = readFileSync(MIGRATION, "utf8");
  const stmts = statements(sql);

  it("has statements to check at all", () => {
    // A renamed or deleted migration directory must fail loudly, not vacuously
    // pass every assertion below against an empty array.
    expect(stmts.length).toBeGreaterThan(10);
  });

  it("contains no DROP and no TRUNCATE", () => {
    const destructive = stmts.filter((s) => /\b(DROP|TRUNCATE)\b/i.test(s));
    expect(destructive).toEqual([]);
  });

  it("only ever ALTERs one of the four new tables", () => {
    const alters = stmts.filter((s) => /^ALTER TABLE/i.test(s));
    // Every ALTER in this file is an ADD CONSTRAINT on a table created a few
    // lines above it. An ALTER naming User, ScheduledPost, Campaign or
    // anything else means a pre-existing table is being modified.
    const offenders = alters.filter((s) => {
      const table = /^ALTER TABLE "([^"]+)"/i.exec(s)?.[1];
      return !table || !NEW_TABLES.includes(table);
    });
    expect(offenders).toEqual([]);
  });

  it("only ADDs on those ALTERs, never drops or retypes a column", () => {
    const alters = stmts.filter((s) => /^ALTER TABLE/i.test(s));
    const notAdditive = alters.filter((s) => !/\bADD\b/i.test(s));
    expect(notAdditive).toEqual([]);
  });

  it("creates exactly the four new tables and no others", () => {
    const created = stmts
      .map((s) => /^CREATE TABLE "([^"]+)"/i.exec(s)?.[1])
      .filter((t): t is string => Boolean(t));
    expect(created.sort()).toEqual([...NEW_TABLES].sort());
  });
});

describe("edit-request models carry no money", () => {
  const schema = readFileSync(SCHEMA, "utf8");
  // Everything from the ported block's banner to the end of the file.
  const marker = "// ─── Editing requests (ported from V2";
  const start = schema.indexOf(marker);
  const block = schema.slice(start);

  it("found the ported block", () => {
    expect(start).toBeGreaterThan(0);
  });

  it("declares no credit, earnings, payout or subsidy field", () => {
    // Field lines only: the block's docblocks legitimately explain what was
    // cut and why, and naming a cut thing in a comment is the opposite of
    // re-introducing it.
    const fields = block
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("//"))
      .filter((line) => !line.trimStart().startsWith("///"));
    const banned =
      /\b(credit|credits|earning|earnings|payout|payouts|subsidis|subsidiz|EditorEarning|CreditLedger|marketplace)/i;
    expect(fields.filter((l) => banned.test(l))).toEqual([]);
  });

  it("declares no LITE plan reference", () => {
    // There is no LITE plan on this branch. Main's Plan enum is
    // FREE PRO MAX ULTRA ADMIN.
    expect(/\bLITE\b/.test(block)).toBe(false);
  });
});
