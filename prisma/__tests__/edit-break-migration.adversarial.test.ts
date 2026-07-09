/**
 * ADVERSARIAL migration guards for the Ultra Inc 8 EditBreak table.
 *
 * The hard rails require: additive-only (no DROP/RENAME/destructive ALTER), a
 * v4 RLS stanza on the new table, the partial-unique "one open break per post"
 * index, defaulted-NOT-NULL new columns (safe backfill), and a timestamp that
 * orders after 20260708150000. This test reads the raw migration.sql so a future
 * edit that weakens any of those FAILS here.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

// NOTE: this test lives in prisma/__tests__, NOT prisma/migrations/__tests__ —
// `prisma migrate deploy` treats EVERY directory under prisma/migrations as a
// migration and fails the whole deploy with P3015 ("could not find the
// migration file") on any non-migration folder. That exact failure blocked the
// production deploys of #714/#713 on 2026-07-08.
const MIG_DIR = path.resolve(
  __dirname,
  "..",
  "migrations",
  "20260708160000_ultra_inc8_edit_break",
);
const sql = readFileSync(path.join(MIG_DIR, "migration.sql"), "utf8");
// DDL only — strip `--` comment lines (the header prose literally says "no
// DROP, no RENAME", which would false-positive the destructive-DDL guards).
const ddl = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");
const upper = ddl.toUpperCase();

describe("EditBreak migration — additive-only", () => {
  it("contains NO destructive DDL (DROP / RENAME / DROP DEFAULT / SET NOT NULL on existing cols)", () => {
    expect(upper).not.toMatch(/DROP\s+TABLE/);
    expect(upper).not.toMatch(/DROP\s+COLUMN/);
    expect(upper).not.toMatch(/RENAME/);
    expect(upper).not.toMatch(/ALTER\s+COLUMN[\s\S]*?DROP\s+DEFAULT/);
    // No SET NOT NULL on an existing column (only brand-new defaulted columns).
    expect(upper).not.toMatch(/ALTER\s+COLUMN[\s\S]*?SET\s+NOT\s+NULL/);
  });

  it("adds the two new ScheduledPost columns as INTEGER NOT NULL DEFAULT 0 (safe backfill)", () => {
    expect(sql).toMatch(/"editBreakCount"\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+0/);
    expect(sql).toMatch(/"editNetMs"\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+0/);
  });

  it("creates the EditBreak table with the modelled columns", () => {
    expect(sql).toMatch(/CREATE TABLE "EditBreak"/);
    for (const col of ["scheduledPostId", "editorUserId", "editRevisionCount", "startedAt", "endedAt"]) {
      expect(sql).toContain(`"${col}"`);
    }
  });
});

describe("EditBreak migration — one-open-break-per-post uniqueness", () => {
  it("ships the PARTIAL unique index over scheduledPostId WHERE endedAt IS NULL", () => {
    // Normalise whitespace so formatting can't hide a missing WHERE clause.
    const flat = sql.replace(/\s+/g, " ");
    expect(flat).toMatch(
      /CREATE UNIQUE INDEX "EditBreak_one_open_per_post" ON "EditBreak"\("scheduledPostId"\) WHERE "endedAt" IS NULL/i,
    );
  });
});

describe("EditBreak migration — RLS v4 stanza (required for new tables)", () => {
  it("enables RLS and revokes anon/authenticated on the new table (deny-all)", () => {
    expect(sql).toMatch(
      /ALTER TABLE "public"\."EditBreak" ENABLE ROW LEVEL SECURITY/,
    );
    expect(sql).toMatch(
      /REVOKE ALL ON TABLE "public"\."EditBreak" FROM anon, authenticated/,
    );
  });

  it("cascades the FKs so orphan breaks can't outlive their post/user", () => {
    const flat = sql.replace(/\s+/g, " ");
    expect(flat).toMatch(/"EditBreak_scheduledPostId_fkey"[\s\S]*?ON DELETE CASCADE/);
    expect(flat).toMatch(/"EditBreak_editorUserId_fkey"[\s\S]*?ON DELETE CASCADE/);
  });
});

describe("EditBreak migration — ordering", () => {
  it("the migration folder timestamp orders after 20260708150000", () => {
    const name = path.basename(MIG_DIR);
    const ts = Number(name.slice(0, 14));
    expect(ts).toBeGreaterThan(20260708150000);
  });

  it("the folder actually exists in the migrations tree", () => {
    const dirs = readdirSync(path.resolve(__dirname, "..", "migrations"));
    expect(dirs).toContain("20260708160000_ultra_inc8_edit_break");
  });

  it("every dir in prisma/migrations holds a migration.sql (a stray dir P3015-fails migrate deploy)", () => {
    const migRoot = path.resolve(__dirname, "..", "migrations");
    const entries = readdirSync(migRoot, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const contents = readdirSync(path.join(migRoot, e.name));
      expect(
        contents,
        `prisma/migrations/${e.name} has no migration.sql — prisma migrate deploy will P3015-fail the whole production deploy (this is what blocked #713/#714)`,
      ).toContain("migration.sql");
    }
  });
});
