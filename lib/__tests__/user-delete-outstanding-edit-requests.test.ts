/**
 * RUGC-B-P1-03 — the SCHEMA half of "a creator can delete their account once
 * their editing jobs are finished".
 *
 * The guard in `lib/user-delete.ts` only refuses OUTSTANDING work. What makes
 * the delete actually SUCCEED for a creator with a finished history is the
 * relation: `EditRequest.creator` must be `onDelete: SetNull` so the request
 * DETACHES, and `EditorEarning.request` must stay `onDelete: Restrict` so the
 * editor's pay record survives underneath it.
 *
 * Those two facts live in `prisma/schema.prisma` and in one migration, where no
 * unit test would otherwise look. Flip either one back and every runtime test in
 * this repo still passes while production reverts to the original defect: the
 * cascade hits the Restrict, raises P2003, and the route has already cancelled
 * the user's Stripe subscription. So they are asserted at the source.
 *
 * ⚠️ THIS IS A SOURCE GUARD, NOT A DATABASE TEST. It cannot prove the migration
 * ran; it proves the repo still DECLARES the shape the fix depends on.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const SCHEMA = readFileSync(
  fileURLToPath(new URL("../../prisma/schema.prisma", import.meta.url)),
  "utf8",
);
const MIGRATIONS_DIR = fileURLToPath(
  new URL("../../prisma/migrations", import.meta.url),
);

/** The body of one `model X { ... }` block. */
function model(name: string): string {
  const start = SCHEMA.indexOf(`\nmodel ${name} {`);
  expect(start, `model ${name} not found in schema.prisma`).toBeGreaterThan(-1);
  const end = SCHEMA.indexOf("\n}", start);
  return SCHEMA.slice(start, end);
}

describe("RUGC-B-P1-03 — EditRequest detaches from a deleted creator", () => {
  const editRequest = model("EditRequest");

  it("EditRequest.creatorUserId is NULLABLE", () => {
    // A NOT NULL column cannot be SET NULL, so Postgres would refuse the delete
    // even with the relation action corrected.
    expect(
      /^\s*creatorUserId\s+String\?\s*$/m.test(editRequest),
      "EditRequest.creatorUserId must be `String?`. Making it required again " +
        "re-arms the P2003 that cost a creator their Stripe subscription.",
    ).toBe(true);
  });

  it("EditRequest.creator is onDelete: SetNull, NOT Cascade", () => {
    const rel = editRequest
      .split("\n")
      .find((l) => l.includes('@relation("EditRequestCreator"'));
    expect(rel, 'the "EditRequestCreator" relation is gone').toBeDefined();
    expect(
      rel,
      "EditRequest.creator must be onDelete: SetNull. Under Cascade the delete " +
        "runs into EditorEarning.request's Restrict and fails with P2003, AFTER " +
        "the route has already cancelled the user's Stripe subscription.",
    ).toContain("onDelete: SetNull");
    expect(rel).not.toContain("onDelete: Cascade");
  });

  it("EditorEarning.request stays onDelete: Restrict — the editor's pay survives", () => {
    // The OTHER half. If this ever became Cascade the delete would "work" by
    // destroying the record that an editor was paid, which is the thing the
    // whole design refuses to do.
    const rel = model("EditorEarning")
      .split("\n")
      .find((l) => /^\s*request\s+EditRequest\s+@relation/.test(l));
    expect(rel, "EditorEarning.request relation is gone").toBeDefined();
    expect(
      rel,
      "EditorEarning.request must stay onDelete: Restrict so an accrual " +
        "outlives the request it was earned on.",
    ).toContain("onDelete: Restrict");
  });

  it("a migration actually applies the SET NULL, and does not just declare it", () => {
    // schema.prisma is what Prisma's CLIENT believes; only a migration changes
    // the database. Both must exist or a deploy silently keeps the old FK.
    const sql = readdirSync(MIGRATIONS_DIR)
      .filter((d) => !d.startsWith("."))
      .map((d) => {
        try {
          return readFileSync(join(MIGRATIONS_DIR, d, "migration.sql"), "utf8");
        } catch {
          return "";
        }
      })
      .join("\n");

    const setsNull =
      /ADD CONSTRAINT "EditRequest_creatorUserId_fkey"[\s\S]{0,400}?ON DELETE SET NULL/.test(
        sql,
      );
    expect(
      setsNull,
      "No migration re-adds EditRequest_creatorUserId_fkey with ON DELETE SET " +
        "NULL. schema.prisma alone does not change the database.",
    ).toBe(true);

    expect(
      /ALTER TABLE "EditRequest" ALTER COLUMN "creatorUserId" DROP NOT NULL/.test(sql),
      "No migration drops NOT NULL on EditRequest.creatorUserId.",
    ).toBe(true);
  });
});
