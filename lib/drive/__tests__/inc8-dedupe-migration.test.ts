/**
 * Drive import dedupe — migration ↔ schema consistency.
 *
 * 20260708140000_ultra_inc8_video_drive_dedupe is additive-only, sorts AFTER
 * every other migration, and its CREATE UNIQUE INDEX is derived from (and
 * therefore consistent with) the schema's `@@unique([userId, driveFileId])` on
 * Video — Prisma's default index name and column order. If either side drifts,
 * `migrate deploy` and the generated client disagree and P2002 dedupe silently
 * dies.
 */
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const BASELINE = path.join(
  REPO_ROOT,
  "prisma/migrations/20260717000000_baseline/migration.sql",
);

// ═════════════════════════════════════════════════════════════════════════════
// 1. Baseline: schema ↔ SQL consistency for the Video drive-dedupe unique
// ═════════════════════════════════════════════════════════════════════════════

/** Whitespace-flattened 2026-07-17 baseline migration SQL. */
function baselineFlat(): string {
  return fs.readFileSync(BASELINE, "utf8").replace(/\s+/g, " ");
}

/** The Video model block of prisma/schema.prisma. */
function videoModelBlock(): string {
  const schema = fs.readFileSync(
    path.join(REPO_ROOT, "prisma/schema.prisma"),
    "utf8",
  );
  const match = /model Video \{([\s\S]*?)\n\}/.exec(schema);
  expect(match, "schema.prisma must contain a Video model").not.toBeNull();
  return match![1];
}

describe("Inc 8 dedupe (baseline) — schema/SQL consistency", () => {
  it("schema declares @@unique([userId, driveFileId]) on Video and keeps @@index([driveFileId])", () => {
    const block = videoModelBlock();
    expect(block).toMatch(/@@unique\(\[\s*userId\s*,\s*driveFileId\s*\]\)/);
    // The bare lookup index must survive (id-only driveFileId queries).
    expect(block).toMatch(/@@index\(\[\s*driveFileId\s*\]\)/);
  });

  it("the baseline carries EXACTLY the unique index Prisma derives from the schema's @@unique (name + column order)", () => {
    const block = videoModelBlock();
    const unique = /@@unique\(\[([^\]]+)\]\)/.exec(block);
    expect(unique).not.toBeNull();
    const fields = unique![1].split(",").map((f) => f.trim());
    // Prisma default composite-unique index name: <Model>_<f1>_<f2>_key,
    // columns in @@unique declaration order. The baseline (squash of the chain)
    // must contain this exact statement; a different name or order = drift.
    const expected = `CREATE UNIQUE INDEX "Video_${fields.join("_")}_key" ON "Video"("${fields.join('", "')}")`;
    expect(baselineFlat()).toContain(expected);
    // Belt-and-braces: the fields really are the Inc 8 pair.
    expect(fields).toEqual(["userId", "driveFileId"]);
  });
});
