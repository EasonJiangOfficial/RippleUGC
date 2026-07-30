/**
 * B4, structural half — the application-level idempotency in
 * `createFileResourceFromUpload` only closes the replay window if the DATABASE
 * refuses the second row. Without a unique index, two concurrent confirms both
 * pass any "does a row already exist?" check and both insert, and the
 * P2002-recovery path is dead code that never fires.
 *
 * Verified against production before adding the index (read-only, 2026-07-30):
 * `SELECT "storagePath", count(*) FROM "OrgResource" GROUP BY 1 HAVING count(*)>1`
 * returned zero rows — the table held 0 rows in total, the library having only
 * just shipped — so the index is creatable with no backfill and no data loss.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..", "..");
const schema = readFileSync(path.join(ROOT, "prisma", "schema.prisma"), "utf8");
const migration = readFileSync(
  path.join(
    ROOT,
    "prisma",
    "migrations",
    "20260730120000_org_resource_storage_path_unique",
    "migration.sql",
  ),
  "utf8",
);

/** The `model OrgResource { … }` block, isolated from its siblings. */
function orgResourceModel(): string {
  const m = schema.match(/\nmodel OrgResource \{[\s\S]*?\n\}/);
  expect(m).not.toBeNull();
  return m![0];
}

describe("OrgResource.storagePath is unique", () => {
  it("is declared unique in the Prisma schema", () => {
    expect(orgResourceModel()).toMatch(/@@unique\(\[storagePath\]\)/);
  });

  it("is NOT declared on OrgResourceFolder (which has no storage of its own)", () => {
    const folder = schema.match(/\nmodel OrgResourceFolder \{[\s\S]*?\n\}/)![0];
    expect(folder).not.toMatch(/storagePath/);
  });

  it("has a matching, idempotent migration", () => {
    expect(migration).toMatch(/CREATE UNIQUE INDEX/i);
    expect(migration).toMatch(/IF NOT EXISTS/i);
    expect(migration).toMatch(/"OrgResource"\s*\(\s*"storagePath"\s*\)/);
  });

  it("does not add a NOT NULL constraint — LINK resources have no storagePath", () => {
    expect(migration).not.toMatch(/SET NOT NULL/i);
    expect(orgResourceModel()).toMatch(/storagePath String\?/);
  });
});
