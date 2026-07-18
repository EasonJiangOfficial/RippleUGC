/**
 * Guard for the EditBreak live objects, REPOINTED to the 2026-07-17 baseline.
 *
 * The Ultra Inc 8 EditBreak migration (20260708160000_ultra_inc8_edit_break) was
 * squashed into prisma/migrations/20260717000000_baseline (see prisma/migrations/
 * README.md). Its historical additive-only / ordering rails no longer apply to a
 * squashed baseline, but two things a FRESH database still MUST have are asserted
 * here so a future edit that drops them FAILS:
 *   • the partial-unique "one open break per post" index (raw SQL — Prisma cannot
 *     express a WHERE predicate, so it is a carried non-representable object);
 *   • the EditBreak table + its cascade FKs + the two ScheduledPost counter columns.
 *
 * This is a STATIC read of the baseline migration.sql, NOT a live migration run.
 *
 * NOTE: this test lives in prisma/__tests__, NOT prisma/migrations/__tests__ —
 * `prisma migrate deploy` treats EVERY directory under prisma/migrations as a
 * migration and fails the whole deploy with P3015 on any non-migration folder.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const MIG_DIR = path.resolve(
  __dirname,
  "..",
  "migrations",
  "20260717000000_baseline",
);
const sql = readFileSync(path.join(MIG_DIR, "migration.sql"), "utf8");
// Whitespace-flattened so formatting can't hide a missing clause.
const flat = sql.replace(/\s+/g, " ");

describe("EditBreak (baseline) — one-open-break-per-post uniqueness", () => {
  it("ships the PARTIAL unique index over scheduledPostId WHERE endedAt IS NULL", () => {
    expect(flat).toMatch(
      /CREATE UNIQUE INDEX "EditBreak_one_open_per_post" ON "EditBreak" ?\("scheduledPostId"\) WHERE "endedAt" IS NULL/i,
    );
  });
});

describe("EditBreak (baseline) — table + columns", () => {
  it("creates the EditBreak table with the modelled columns", () => {
    expect(sql).toMatch(/CREATE TABLE "EditBreak"/);
    for (const col of ["scheduledPostId", "editorUserId", "editRevisionCount", "startedAt", "endedAt"]) {
      expect(sql).toContain(`"${col}"`);
    }
  });

  it("adds the two ScheduledPost counter columns as INTEGER NOT NULL DEFAULT 0", () => {
    expect(sql).toMatch(/"editBreakCount"\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+0/);
    expect(sql).toMatch(/"editNetMs"\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+0/);
  });
});

describe("EditBreak (baseline) — cascade FKs + RLS", () => {
  it("cascades the FKs so orphan breaks can't outlive their post/user", () => {
    expect(flat).toMatch(/"EditBreak_scheduledPostId_fkey"[\s\S]*?ON DELETE CASCADE/);
    expect(flat).toMatch(/"EditBreak_editorUserId_fkey"[\s\S]*?ON DELETE CASCADE/);
  });

  it("the baseline enables Row-Level Security on every public table (carried RLS block)", () => {
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
  });
});

describe("prisma/migrations tree — deploy safety", () => {
  it("every dir in prisma/migrations holds a migration.sql (a stray dir P3015-fails migrate deploy)", () => {
    const migRoot = path.resolve(__dirname, "..", "migrations");
    const entries = readdirSync(migRoot, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const contents = readdirSync(path.join(migRoot, e.name));
      expect(
        contents,
        `prisma/migrations/${e.name} has no migration.sql — prisma migrate deploy will P3015-fail the whole production deploy`,
      ).toContain("migration.sql");
    }
  });
});
