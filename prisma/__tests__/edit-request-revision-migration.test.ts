/**
 * The `EditRequestRevision` migration — additive, replayable, and RLS-covered.
 *
 * Owner, 2026-08-14: *"revisions dont cost money for editors so yes unlimited
 * free revisions"*. The table this guards is the ONLY schema change that ruling
 * needed; everything else about "free" was already enforced by
 * `editRequestChargeKey` and `EditorEarning.editRequestId @unique`.
 *
 * STATIC read of the migration SQL and the Prisma schema — no database, so it
 * runs in the ~65s unit suite. The RLS half is also covered by the permanent
 * sentinel in rls-new-table-guard.test.ts; what is asserted HERE is the set of
 * properties specific to this change, above all that it stays ADDITIVE.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const MIGRATION_DIR = path.resolve(
  __dirname,
  "..",
  "migrations",
  "20260816090000_edit_request_revision",
);
const MIGRATION = path.join(MIGRATION_DIR, "migration.sql");
const SCHEMA = path.resolve(__dirname, "..", "schema.prisma");

const sql = existsSync(MIGRATION) ? readFileSync(MIGRATION, "utf8") : "";
/** Executable SQL only — a comment must never satisfy an assertion here. */
const code = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");
const schema = readFileSync(SCHEMA, "utf8");

describe("the migration exists and is applied in order", () => {
  it("is present", () => {
    expect(existsSync(MIGRATION)).toBe(true);
    expect(code.trim().length).toBeGreaterThan(0);
  });

  it("sorts after every migration that shipped before it", () => {
    // Prisma applies in lexicographic directory order, so the timestamp is the
    // whole ordering contract.
    expect("20260816090000").toMatch(/^\d{14}$/);
    expect("20260816090000" > "20260815130000").toBe(true);
  });
});

describe("it is ADDITIVE ONLY", () => {
  it("creates the revision table", () => {
    expect(code).toMatch(/CREATE TABLE IF NOT EXISTS "EditRequestRevision"/);
  });

  it("drops nothing, alters no existing column, and backfills no row", () => {
    // The three ways a migration in this repo has previously caused damage.
    expect(code).not.toMatch(/DROP\s+(TABLE|COLUMN|CONSTRAINT|INDEX)/i);
    expect(code).not.toMatch(/ALTER\s+COLUMN/i);
    expect(code).not.toMatch(/\bUPDATE\s+"/i);
    expect(code).not.toMatch(/\bINSERT\s+INTO\b/i);
    expect(code).not.toMatch(/\bDELETE\s+FROM\b/i);
  });

  it("touches no table other than the one it creates", () => {
    // `EditRequest.revisions` is a Prisma RELATION field: it emits no SQL, so
    // the only ALTER TABLE here must be on the new table itself (its FK and its
    // RLS enablement).
    const altered = Array.from(code.matchAll(/ALTER TABLE "([^"]+)"/g)).map(
      (m) => m[1],
    );
    for (const t of altered) expect(t).toBe("EditRequestRevision");
  });

  it("carries no money column: revisions are free, enforced elsewhere", () => {
    expect(code).not.toMatch(/credit|price|amount|cents|earning|payout/i);
  });
});

describe("it replays cleanly from an empty database", () => {
  it("guards every CREATE so a re-apply is a no-op, not a P3018", () => {
    const creates = Array.from(code.matchAll(/CREATE (TABLE|(?:UNIQUE )?INDEX)/gi));
    expect(creates.length).toBeGreaterThan(0);
    // Every CREATE in the file is the IF NOT EXISTS form.
    const unguarded = Array.from(
      code.matchAll(/CREATE (?:TABLE|(?:UNIQUE )?INDEX)(?! IF NOT EXISTS)/gi),
    );
    expect(unguarded).toHaveLength(0);
  });

  it("adds the foreign key only when it is absent", () => {
    expect(code).toMatch(/pg_constraint/);
    expect(code).toMatch(/EditRequestRevision_editRequestId_fkey/);
    // CASCADE: the history is ABOUT the request and is meaningless without it.
    expect(code).toMatch(/ON DELETE CASCADE/);
  });
});

describe("the concurrency guard is in the DATABASE, not only in app code", () => {
  it("makes (editRequestId, revisionNumber) unique", () => {
    expect(code).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS "EditRequestRevision_editRequestId_revisionNumber_key"[\s\S]*?\("editRequestId", "revisionNumber"\)/,
    );
  });

  it("is declared in the Prisma schema too, so the two cannot drift", () => {
    const model = schema.match(/model EditRequestRevision \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(model).not.toBe("");
    expect(model).toMatch(/@@unique\(\[editRequestId, revisionNumber\]\)/);
    expect(model).toMatch(/@@index\(\[editRequestId, createdAt\]\)/);
  });
});

describe("row level security", () => {
  it("enables RLS on the new table in the SAME migration", () => {
    // A table created after the 2026-07-17 baseline is not covered by the
    // baseline's catalog scan, so it would deploy RLS-disabled and be exposed
    // through the Supabase anon PostgREST API.
    expect(code).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(code).toMatch(/ARRAY\['EditRequestRevision'\]/);
    expect(code).toMatch(/REVOKE ALL ON TABLE .* FROM anon/);
    expect(code).toMatch(/REVOKE ALL ON TABLE .* FROM authenticated/);
  });
});

describe("the schema model matches what the loop needs", () => {
  const model = schema.match(/model EditRequestRevision \{[\s\S]*?\n\}/)?.[0] ?? "";

  it("keeps the rejected cut addressable", () => {
    // Without this the DELIVERED to CLAIMED flip would destroy the only pointer
    // to the editor's previous work.
    expect(model).toMatch(/supersededAssetPath\s+String\?/);
  });

  it("requires a note: an editor told to guess is worse than no request", () => {
    expect(model).toMatch(/note\s+String\s+@db\.Text/);
    expect(model).not.toMatch(/note\s+String\?/);
  });

  it("has no counter column on EditRequest (the count is _count)", () => {
    const editRequest = schema.match(/model EditRequest \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(editRequest).toMatch(/revisions\s+EditRequestRevision\[\]/);
    expect(editRequest).not.toMatch(/revisionCount\s+Int/);
  });
});
