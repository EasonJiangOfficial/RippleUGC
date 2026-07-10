/**
 * lib/ultra/__tests__/slot-unique-scope-migration.test.ts — W1.
 *
 * The Inc-9 slot-unique index (20260708170000_ultra_inc9_slot_unique) was GLOBAL
 * across every campaign, but only the ULTRA managed paths handle its P2002 — so
 * routine same-instant collisions between NORMAL non-Ultra planner/drive
 * placeholders (prod: 68 duplicate occupying rows) now break ensure-daily-rows,
 * the non-managed create, script-drop, and drive-fill. This migration NARROWS the
 * invariant to VA-grid-managed rows via a new `vaGridManaged` discriminator.
 *
 * File-level assertions (no DB), per the review-gate ruling:
 *   • the additive `vaGridManaged BOOLEAN NOT NULL DEFAULT false` column,
 *   • a NEW-name index `..._vaGrid_active_key` whose predicate ANDs
 *     `vaGridManaged IS TRUE`, CREATED BEFORE the old one is dropped (so the
 *     invariant is never absent), then a DROP of the old `..._active_key`,
 *   • no data-migration / pre-deploy scan (the narrowed index starts empty),
 *   • the migration sorts AFTER the original + is timestamp-unique,
 *   • the schema declares the column, and
 *   • isSlotConflictError is repointed to the NEW index name (keeping the
 *     scheduledAt+campaignId fallbacks).
 */
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { Prisma } from "@prisma/client";
import { isSlotConflictError } from "@/lib/ultra/snap-schedule";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "prisma/migrations");
const ORIGINAL = "20260708170000_ultra_inc9_slot_unique";
const SCOPE = "20260708180000_scope_va_grid_slot_unique";
const OLD_INDEX_NAME = "ScheduledPost_campaignId_scheduledAt_active_key";
const NEW_INDEX_NAME = "ScheduledPost_campaignId_scheduledAt_vaGrid_active_key";

/** SQL statements with `--` comment lines stripped + whitespace collapsed. */
function migrationStatements(dir: string): string[] {
  const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, dir, "migration.sql"), "utf8");
  const noComments = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  return noComments
    .split(";")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length > 0);
}

function scheduledPostModelBlock(): string {
  const schema = fs.readFileSync(path.join(REPO_ROOT, "prisma/schema.prisma"), "utf8");
  const match = /model ScheduledPost \{([\s\S]*?)\n\}/.exec(schema);
  expect(match, "schema.prisma must contain a ScheduledPost model").not.toBeNull();
  return match![1];
}

describe("Inc 9 slot-unique SCOPE migration — narrow to vaGridManaged", () => {
  it("adds the vaGridManaged discriminator, creates the NEW-name narrowed index, then drops the old GLOBAL one", () => {
    const statements = migrationStatements(SCOPE);

    const addColumn = statements.find((s) => /ALTER TABLE .*ADD COLUMN/i.test(s));
    expect(addColumn, "must add the vaGridManaged column").toBeDefined();
    // Additive + safe backfill: NOT NULL DEFAULT false → every existing row is
    // unflagged, so the narrowed index starts empty (no pre-deploy scan needed).
    expect(addColumn!).toMatch(/"vaGridManaged"\s+BOOLEAN\s+NOT NULL\s+DEFAULT\s+false/i);

    const create = statements.find((s) => /^CREATE UNIQUE INDEX/i.test(s));
    expect(create, "must create the narrowed unique index").toBeDefined();
    // NEW name — the predicate changed (a genuinely different constraint), so it
    // gets its own name; isSlotConflictError is repointed to it.
    expect(create!).toContain(`"${NEW_INDEX_NAME}"`);
    // SAME columns + order as the original.
    expect(create!).toMatch(/ON "ScheduledPost"\("campaignId", "scheduledAt"\)/);
    // Narrowed predicate: vaGridManaged IS TRUE AND campaignId NOT NULL AND occupying status.
    expect(create!).toMatch(/WHERE .*"vaGridManaged" IS TRUE/i);
    expect(create!).toMatch(/AND "campaignId" IS NOT NULL/i);
    expect(create!).toMatch(/"status" IN \('SCHEDULED', 'PENDING_APPROVAL', 'PUBLISHING'\)/);

    const drop = statements.find((s) => /^DROP INDEX/i.test(s));
    expect(drop, "must drop the old GLOBAL index").toBeDefined();
    expect(drop!).toContain(`"${OLD_INDEX_NAME}"`);

    // DECISIVE (gate ruling): the NEW index is created BEFORE the old one is
    // dropped, so the slot-unique invariant is never absent for even one statement.
    const createIdx = statements.findIndex((s) => /^CREATE UNIQUE INDEX/i.test(s));
    const dropIdx = statements.findIndex((s) => /^DROP INDEX/i.test(s));
    expect(createIdx).toBeGreaterThanOrEqual(0);
    expect(dropIdx).toBeGreaterThan(createIdx);
  });

  it("has EXACTLY the three expected statements (no stray writes / data migration)", () => {
    const statements = migrationStatements(SCOPE);
    expect(statements).toHaveLength(3);
    // No pre-deploy duplicate SCAN is embedded (the narrowed index starts empty).
    for (const s of statements) {
      expect(s).not.toMatch(/\bSELECT\b/i);
      expect(s).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|INSERT)\b/i);
    }
  });

  it("sorts strictly AFTER the original slot-unique migration and is timestamp-unique", () => {
    const dirs = fs
      .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d{14}_/.test(d.name))
      .map((d) => d.name);
    expect(dirs).toContain(ORIGINAL);
    expect(dirs).toContain(SCOPE);
    expect(SCOPE.slice(0, 14) > ORIGINAL.slice(0, 14)).toBe(true);
    const scopeTs = SCOPE.slice(0, 14);
    expect(dirs.filter((d) => d !== SCOPE && d.slice(0, 14) === scopeTs)).toEqual([]);
  });

  it("does NOT edit the already-deployed original Inc-9 migration (still same-name global index)", () => {
    // The original migration must remain untouched — a new migration re-scopes the
    // invariant; editing a deployed migration would drift the migration history.
    const original = migrationStatements(ORIGINAL);
    const create = original.find((s) => /^CREATE UNIQUE INDEX/i.test(s));
    expect(create, "original migration still creates its index").toBeDefined();
    expect(create!).toContain(`"${OLD_INDEX_NAME}"`);
    // The original never referenced vaGridManaged (the column did not exist yet).
    expect(original.join(" ")).not.toMatch(/vaGridManaged/i);
  });

  it("schema.prisma declares vaGridManaged Boolean @default(false) on ScheduledPost", () => {
    const block = scheduledPostModelBlock();
    expect(block).toMatch(/vaGridManaged\s+Boolean\s+@default\(false\)/);
  });

  it("isSlotConflictError matches the NEW index name — string, array, and message forms; still matches the old name via fallback", () => {
    const stringTarget = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "6.19.3",
      meta: { target: NEW_INDEX_NAME },
    });
    expect(isSlotConflictError(stringTarget)).toBe(true);

    const arrayTarget = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "6.19.3",
      meta: { target: ["campaignId", "scheduledAt"] },
    });
    expect(isSlotConflictError(arrayTarget)).toBe(true);

    const messageOnly = new Prisma.PrismaClientKnownRequestError(
      `Unique constraint failed on the constraint: \`${NEW_INDEX_NAME}\``,
      { code: "P2002", clientVersion: "6.19.3" },
    );
    expect(isSlotConflictError(messageOnly)).toBe(true);

    // The OLD name still contains "scheduledAt", so an in-flight P2002 during the
    // deploy window (old index still live) is caught by the string fallback.
    const oldNameTarget = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "6.19.3",
      meta: { target: OLD_INDEX_NAME },
    });
    expect(isSlotConflictError(oldNameTarget)).toBe(true);

    // A DIFFERENT P2002 (the Video drive-dedupe) must NOT be treated as a slot conflict.
    const other = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "6.19.3",
      meta: { target: ["userId", "driveFileId"] },
    });
    expect(isSlotConflictError(other)).toBe(false);
  });
});
