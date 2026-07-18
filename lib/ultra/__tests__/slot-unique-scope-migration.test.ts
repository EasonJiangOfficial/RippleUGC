/**
 * lib/ultra/__tests__/slot-unique-scope-migration.test.ts — W1.
 *
 * The VA-grid-scoped slot-unique index (from 20260708180000_scope_va_grid_slot_unique,
 * which narrowed the original global Inc-9 index) was squashed into
 * prisma/migrations/20260717000000_baseline (see prisma/migrations/README.md). The
 * PARTIAL unique index is a carried non-representable object (Prisma cannot express a
 * WHERE predicate). This suite pins:
 *   • the baseline carries the NEW-name narrowed partial-unique index with the exact
 *     vaGridManaged / campaignId / occupying-status predicate,
 *   • the schema declares the vaGridManaged discriminator column, and
 *   • isSlotConflictError is repointed to the NEW index name (keeping the
 *     scheduledAt+campaignId + old-name fallbacks).
 *
 * The historical "create-before-drop" / "does-not-edit-original" ordering rails no
 * longer apply to a squashed baseline and are dropped.
 */
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { Prisma } from "@prisma/client";
import { isSlotConflictError } from "@/lib/ultra/snap-schedule";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const BASELINE = path.join(
  REPO_ROOT,
  "prisma/migrations/20260717000000_baseline/migration.sql",
);
const OLD_INDEX_NAME = "ScheduledPost_campaignId_scheduledAt_active_key";
const NEW_INDEX_NAME = "ScheduledPost_campaignId_scheduledAt_vaGrid_active_key";

const baselineFlat = fs.readFileSync(BASELINE, "utf8").replace(/\s+/g, " ");

function scheduledPostModelBlock(): string {
  const schema = fs.readFileSync(path.join(REPO_ROOT, "prisma/schema.prisma"), "utf8");
  const match = /model ScheduledPost \{([\s\S]*?)\n\}/.exec(schema);
  expect(match, "schema.prisma must contain a ScheduledPost model").not.toBeNull();
  return match![1];
}

describe("Inc 9 slot-unique SCOPE — narrowed VA-grid index (baseline)", () => {
  it("carries the NEW-name narrowed partial-unique index with the exact predicate", () => {
    // NEW name — the predicate is a genuinely different constraint.
    expect(baselineFlat).toContain(`"${NEW_INDEX_NAME}"`);
    // SAME columns + order as the original global index.
    expect(baselineFlat).toMatch(
      new RegExp(`"${NEW_INDEX_NAME}" ON "ScheduledPost" ?\\("campaignId", "scheduledAt"\\)`),
    );
    // Narrowed predicate: vaGridManaged IS TRUE AND campaignId NOT NULL AND occupying status.
    expect(baselineFlat).toMatch(/"vaGridManaged" IS TRUE/i);
    expect(baselineFlat).toMatch(/AND "campaignId" IS NOT NULL/i);
    expect(baselineFlat).toMatch(/"status" IN \('SCHEDULED', 'PENDING_APPROVAL', 'PUBLISHING'\)/);
  });

  it("does NOT carry the old GLOBAL-name index (it was superseded by the narrowed one)", () => {
    expect(baselineFlat).not.toContain(`"${OLD_INDEX_NAME}"`);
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
