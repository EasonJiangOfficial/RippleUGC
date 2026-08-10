/**
 * prisma/migrations/20260813120000_admin_account_connection — a SOURCE guard.
 *
 * The correctness of this migration is almost entirely an ABSENCE, and absences
 * do not show up in a diff read six months later:
 *
 *   1. IT MUST TOUCH NO EXISTING TABLE. The entire containment argument for
 *      admin-controlled connection is that its storage is a NEW table, so the
 *      inevitable window between "code deployed" and "owner ran migrate deploy"
 *      cannot break anything. One `ALTER TABLE "ConnectedAccount"` in here and
 *      Prisma's default select turns that window into a P2022 on every
 *      connected-account query in the product — 195 campaigns, none of them
 *      boosted, all broken to add a field for a feature that applies to none
 *      of them.
 *   2. IT MUST HAVE NO FOREIGN KEYS. An audit row has to outlive the thing it
 *      audits. CASCADE would delete the evidence when the account (or the
 *      admin's own user row) goes; RESTRICT would block an ordinary disconnect.
 *   3. IT MUST WRITE NO ROWS. A backfilled attribution row is a fabricated
 *      claim that a named admin did something they did not do.
 *
 * A FILE-CONTENT test: it opens no database and needs none, exactly like the
 * other migration guards in this directory.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DIR = "20260813120000_admin_account_connection";

const SQL = readFileSync(
  fileURLToPath(new URL(`../migrations/${DIR}/migration.sql`, import.meta.url)),
  "utf8",
);

/**
 * Comments outnumber statements heavily here and every dangerous word this
 * suite looks for ("ALTER TABLE", "REFERENCES", "UPDATE") appears in prose
 * EXPLAINING why it is not there — matching raw text would pass on a file that
 * says "no REFERENCES" and fail on nothing. Executable SQL is extracted first.
 * Line comments only; the file has no block comments.
 */
const STATEMENTS = SQL.split("\n")
  .map((line) => line.replace(/--.*$/, ""))
  .join("\n")
  .replace(/\s+/g, " ")
  .trim();

describe("AdminAccountConnection — who connected a boosted campaign's account", () => {
  it("creates exactly ONE table, and it is the new one", () => {
    const created = [...STATEMENTS.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?"(\w+)"/g)].map(
      (m) => m[1],
    );
    expect(created).toEqual(["AdminAccountConnection"]);
  });

  it("⛔ TOUCHES NO EXISTING TABLE — the whole containment property", () => {
    // The moment this migration touches ConnectedAccount / Campaign / User, the
    // undeployed-migration window stops being confined to the new code path
    // and lands inside every connected-account query in the product.
    //
    // Asserted as "the ONLY table this file names is the new one" rather than
    // "no ALTER TABLE": the mandatory RLS block legitimately runs
    // `EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', …)` over
    // `ARRAY['AdminAccountConnection']`. A blanket ALTER ban would have to be
    // suppressed for that, and a suppressed guard catches nothing. Naming every
    // table literal instead catches BOTH a direct `ALTER TABLE "Campaign"` and
    // a smuggled `ARRAY['ConnectedAccount']` inside the RLS loop.
    const quoted = [...STATEMENTS.matchAll(/"([A-Z]\w+)"/g)].map((m) => m[1]);
    const singleQuotedTables = [...STATEMENTS.matchAll(/'([A-Z]\w+)'/g)].map((m) => m[1]);
    const named = new Set(
      [...quoted, ...singleQuotedTables].filter((n) => !n.includes("_")),
    );
    expect([...named]).toEqual(["AdminAccountConnection"]);

    for (const existing of ["ConnectedAccount", "Campaign", "User"]) {
      expect(STATEMENTS).not.toMatch(new RegExp(`["']${existing}["']`));
    }
  });

  it("its only ALTER TABLE is the mandatory RLS enablement on its own table", () => {
    const alters = [...STATEMENTS.matchAll(/ALTER TABLE [^,)']*/gi)].map((m) => m[0]);
    expect(alters).toEqual(["ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY"]);
    expect(STATEMENTS).toMatch(/ARRAY\['AdminAccountConnection'\]/);
  });

  it("enables RLS — the post-baseline sentinel's requirement, met on purpose", () => {
    // prisma/__tests__/rls-new-table-guard.test.ts enforces this globally; this
    // asserts it locally too, so deleting the block fails the table's OWN suite
    // and not only a distant sentinel whose failure reads as unrelated.
    expect(STATEMENTS).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(STATEMENTS).toMatch(/REVOKE ALL ON TABLE .* FROM anon/);
    expect(STATEMENTS).toMatch(/REVOKE ALL ON TABLE .* FROM authenticated/);
    // No POLICY: RLS with no policy means owner/bypassrls only, which is what
    // the Prisma client connects as. A policy would be a second, weaker door.
    expect(STATEMENTS).not.toMatch(/CREATE POLICY/i);
  });

  it("⛔ HAS NO FOREIGN KEYS — an audit row outlives what it audits", () => {
    expect(STATEMENTS).not.toMatch(/\bREFERENCES\b/i);
    expect(STATEMENTS).not.toMatch(/\bON DELETE\b/i);
    expect(STATEMENTS).not.toMatch(/\bFOREIGN KEY\b/i);
    expect(STATEMENTS).not.toMatch(/\bCASCADE\b/i);
  });

  it("⛔ WRITES NO ROWS — a backfilled attribution is a fabricated claim", () => {
    expect(STATEMENTS).not.toMatch(/\bINSERT\b/i);
    expect(STATEMENTS).not.toMatch(/\bUPDATE\b/i);
  });

  it("DROPS nothing and deletes nothing", () => {
    expect(STATEMENTS).not.toMatch(/\bDROP\b/i);
    expect(STATEMENTS).not.toMatch(/\bTRUNCATE\b/i);
    expect(STATEMENTS).not.toMatch(/\bDELETE\b/i);
  });

  it("carries the four attribution columns, all NOT NULL", () => {
    // Nullable attribution is no attribution: a row that can omit the admin is
    // a row that will.
    for (const col of [
      "connectedAccountId",
      "campaignId",
      "creatorUserId",
      "connectedByAdminId",
    ]) {
      expect(STATEMENTS).toMatch(new RegExp(`"${col}"\\s+TEXT\\s+NOT NULL`));
    }
  });

  it("the detach columns are NULLABLE — a live binding has not been detached", () => {
    expect(STATEMENTS).toMatch(/"detachedAt"\s+TIMESTAMP\(3\)\s*,/);
    expect(STATEMENTS).toMatch(/"detachedByAdminId"\s+TEXT\s*,/);
  });

  it("is idempotent — re-appliable to a scratch database that has it", () => {
    expect(STATEMENTS).toMatch(/CREATE TABLE IF NOT EXISTS/i);
    const indexes = [...STATEMENTS.matchAll(/CREATE (?:UNIQUE )?INDEX ([^ ]+) /gi)].map(
      (m) => m[1],
    );
    expect(indexes.length).toBeGreaterThan(0);
    for (const kw of indexes) expect(kw.toUpperCase()).toBe("IF");
  });

  it("is unique on (connectedAccountId, campaignId) so a re-bind is idempotent", () => {
    expect(STATEMENTS).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS "AdminAccountConnection_connectedAccountId_campaignId_key" ON "AdminAccountConnection" \("connectedAccountId", "campaignId"\)/,
    );
  });

  it("indexes the three questions an operator actually asks", () => {
    // by campaign (the admin surface), by creator (support), by admin (audit).
    for (const col of ["campaignId", "creatorUserId", "connectedByAdminId"]) {
      expect(STATEMENTS).toMatch(
        new RegExp(`CREATE INDEX IF NOT EXISTS "AdminAccountConnection_${col}_idx"`),
      );
    }
  });

  it("says out loud that it is WRITTEN AND NOT APPLIED", () => {
    // Every migration in this tree is authored, never run — the repo-root
    // .env.local points at PRODUCTION. A file that forgets to say so is a file
    // someone runs.
    expect(SQL).toMatch(/WRITTEN, NOT APPLIED/);
  });
});
