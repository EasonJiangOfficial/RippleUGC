/**
 * Guard for the PublicCreator (platform, lower(username)) EXPRESSION index,
 * REPOINTED to the 2026-07-17 baseline.
 *
 * The 20260708150000_public_creator_lower_username_idx migration was squashed into
 * prisma/migrations/20260717000000_baseline (see prisma/migrations/README.md). The
 * functional index is a carried non-representable object (Prisma cannot express a
 * functional/expression index). This pins its exact DDL so a future edit that drops
 * it — or degrades it to an exact-case column index that would not serve
 * case-insensitive handle lookups — FAILS.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const sql = readFileSync(
  join(process.cwd(), "prisma", "migrations", "20260717000000_baseline", "migration.sql"),
  "utf-8",
);
const flat = sql.replace(/\s+/g, " ");

describe("PublicCreator lower(username) expression index (baseline)", () => {
  it("carries the guarded expression index on (platform, lower(username))", () => {
    expect(flat).toMatch(
      /CREATE INDEX IF NOT EXISTS "PublicCreator_platform_lower_username_idx" ON "PublicCreator" ?\("platform", lower\("username"\)\)/i,
    );
  });

  it("is a case-insensitive EXPRESSION index (lower(username)), not an exact-case column index", () => {
    // The exact-case unique index is separate; this one MUST use lower("username").
    expect(flat).toMatch(/"PublicCreator_platform_lower_username_idx"[\s\S]*?lower\("username"\)/i);
  });
});
