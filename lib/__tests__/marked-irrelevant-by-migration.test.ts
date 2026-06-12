/**
 * Migration guard test for the markedIrrelevantBy actor column: the
 * migration must be ADDITIVE (a single guarded column add, no
 * drops/renames/type changes) and GUARDED (IF NOT EXISTS) — the column
 * already exists on databases migrated through
 * 20260609140000_platform_post_marked_irrelevant, so re-application and
 * parallel-branch ordering must be no-ops there. Same pin pattern as
 * lib/__tests__/performance-emails-migration.test.ts.
 *
 * Also pins the pure actor-normalization helper the routes share
 * (lib/marked-irrelevant.ts): anything other than a literal "CREATOR" stamp
 * resolves to BRAND — the fail-closed mapping the creator clear rules
 * (money safety) depend on.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { markedIrrelevantActor } from "@/lib/marked-irrelevant";

const NAME = "20260616000000_platform_post_marked_irrelevant_by";

describe(`migration ${NAME}`, () => {
  const sql = readFileSync(
    join(process.cwd(), "prisma", "migrations", NAME, "migration.sql"),
    "utf-8",
  );
  const statements = sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--") && l.trim().length > 0);

  it("only ADDs a guarded column on the right table", () => {
    expect(statements).toHaveLength(1);
    const stmt = statements[0];
    expect(stmt).toContain('ALTER TABLE "PlatformPost"');
    expect(stmt).toContain('ADD COLUMN IF NOT EXISTS "markedIrrelevantBy"');
  });

  it("is strictly additive (no destructive keywords) and nullable", () => {
    const upper = sql.toUpperCase();
    for (const keyword of [
      "DROP ",
      "RENAME ",
      "ALTER COLUMN",
      "DELETE ",
      "UPDATE ",
    ]) {
      expect(upper).not.toContain(keyword);
    }
    // Nullable on purpose: null = relevant (or a legacy brand mark when
    // markedIrrelevantAt is set).
    expect(statements[0]).not.toContain("NOT NULL");
  });
});

describe("markedIrrelevantActor — fail-closed actor mapping", () => {
  const at = new Date("2026-06-01");

  it("is null for an unmarked post regardless of any stale actor", () => {
    expect(
      markedIrrelevantActor({ markedIrrelevantAt: null, markedIrrelevantBy: null }),
    ).toBeNull();
    expect(
      markedIrrelevantActor({
        markedIrrelevantAt: null,
        markedIrrelevantBy: "CREATOR",
      }),
    ).toBeNull();
  });

  it("maps the literal stamps", () => {
    expect(
      markedIrrelevantActor({ markedIrrelevantAt: at, markedIrrelevantBy: "CREATOR" }),
    ).toBe("CREATOR");
    expect(
      markedIrrelevantActor({ markedIrrelevantAt: at, markedIrrelevantBy: "BRAND" }),
    ).toBe("BRAND");
  });

  it("treats legacy marks (null actor / old brand-side userId) as BRAND", () => {
    expect(
      markedIrrelevantActor({ markedIrrelevantAt: at, markedIrrelevantBy: null }),
    ).toBe("BRAND");
    expect(
      markedIrrelevantActor({
        markedIrrelevantAt: at,
        markedIrrelevantBy: "cuid-of-some-brand-user",
      }),
    ).toBe("BRAND");
  });
});
