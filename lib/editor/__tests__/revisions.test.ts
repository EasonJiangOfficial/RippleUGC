/**
 * lib/editor/revisions.ts — the numbered revision ledger's single authority.
 *
 * Three things are pinned here:
 *
 *  1. THE ROUND NUMBER AGREES WITH THE STATE MACHINE. The ledger row must carry
 *     the value `editRevisionCount` holds AFTER the bump. Two places compute
 *     that number — `planFootageTransition(..., "REQUEST_REVISION")` for the
 *     post patch and `revisionEventCreateData` for the row — so this suite runs
 *     the REAL state machine and asserts they land on the same integer. If one
 *     ever changes, the row and the column would silently start disagreeing and
 *     every "revision N asked for X" join would be wrong; this fails instead.
 *
 *  2. NULL IS NOT A NUMBER. `revisionNumber = NULL` means "written before
 *     numbering existed" — not round 0, not round 1. The pre-existing rows are
 *     deliberately NOT backfilled: `editRevisionCount` pre-dates the ledger
 *     table and already counted rounds nobody wrote a row for, so a
 *     `row_number()` backfill would fabricate provenance. The migration guard
 *     below is the tripwire on that, and the source guard is the tripwire on
 *     anyone "tidying" a NULL away with `?? 0`.
 *
 *  3. THE DOUBLE-SUBMIT IS A CONFLICT, NOT A CRASH. A P2002 on
 *     `@@unique([scheduledPostId, revisionNumber])` must be recognisable so
 *     both writers can report 409 instead of letting Prisma's error become a
 *     500.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { planFootageTransition } from "@/lib/footage/workflow";
import {
  revisionEventCreateData,
  isDuplicateRevisionRound,
} from "@/lib/editor/revisions";

const BASE = {
  scheduledPostId: "sp-1",
  source: "VA_BRAND",
  requestedByUserId: "va-1",
  brandId: "brand-1",
  supersededVideoId: "edited-cut-1",
} as const;

describe("revisionEventCreateData — the round number", () => {
  it("numbers the row with editRevisionCount AFTER the bump", () => {
    expect(
      revisionEventCreateData({ ...BASE, currentEditRevisionCount: 1 })
        .revisionNumber,
    ).toBe(2);
  });

  it.each([0, 1, 4, 17])(
    "agrees with planFootageTransition's bump for editRevisionCount %i",
    (count) => {
      const plan = planFootageTransition(
        {
          creativePhase: "FEEDBACK",
          editorState: "DONE",
          hasVideo: true,
          footageApprovedAt: null,
          editRevisionCount: count,
        },
        "REQUEST_REVISION",
      );
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;

      const row = revisionEventCreateData({
        ...BASE,
        currentEditRevisionCount: count,
      });
      // The row's number IS the column's new value. Not off by one, and not a
      // running count of ledger rows.
      expect(row.revisionNumber).toBe(plan.patch.editRevisionCount);
    },
  );

  it("carries the superseded cut through, and null when there is none", () => {
    expect(
      revisionEventCreateData({ ...BASE, currentEditRevisionCount: 1 })
        .supersededVideoId,
    ).toBe("edited-cut-1");
    expect(
      revisionEventCreateData({
        ...BASE,
        currentEditRevisionCount: 1,
        supersededVideoId: null,
      }).supersededVideoId,
    ).toBeNull();
  });

  it("normalises the note: trimmed, and empty/absent becomes null", () => {
    const withNote = revisionEventCreateData({
      ...BASE,
      currentEditRevisionCount: 1,
      note: "  tighten the hook  ",
    });
    expect(withNote.note).toBe("tighten the hook");
    expect(
      revisionEventCreateData({ ...BASE, currentEditRevisionCount: 1, note: "   " })
        .note,
    ).toBeNull();
    expect(
      revisionEventCreateData({ ...BASE, currentEditRevisionCount: 1 }).note,
    ).toBeNull();
  });
});

describe("isDuplicateRevisionRound", () => {
  it("recognises a P2002 naming the column list", () => {
    expect(
      isDuplicateRevisionRound(
        Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
          meta: { target: ["scheduledPostId", "revisionNumber"] },
        }),
      ),
    ).toBe(true);
  });

  it("recognises a P2002 naming the constraint instead of the columns", () => {
    expect(
      isDuplicateRevisionRound(
        Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
          meta: { target: "PostRevisionEvent_scheduledPostId_revisionNumber_key" },
        }),
      ),
    ).toBe(true);
  });

  it("does NOT swallow a P2002 from a different index", () => {
    expect(
      isDuplicateRevisionRound(
        Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
          meta: { target: ["campaignId", "vaGridManaged"] },
        }),
      ),
    ).toBe(false);
  });

  it.each([
    ["a plain failure", new Error("DB down")],
    ["another Prisma code", Object.assign(new Error("nope"), { code: "P2025" })],
    ["null", null],
    ["a string", "P2002"],
  ])("is false for %s", (_label, err) => {
    expect(isDuplicateRevisionRound(err)).toBe(false);
  });
});

// ── NULL means "before numbering", and stays that way ────────────────────────

describe("revisionNumber NULL rows stay legal and are never turned into a number", () => {
  const migrationsDir = join(process.cwd(), "prisma", "migrations");
  /**
   * Every migration's SQL with `--` comment lines stripped, split into
   * statements, keeping only the ones that touch `PostRevisionEvent`. Comments
   * are dropped deliberately: other migrations discuss `row_number()` and
   * `NULLS NOT DISTINCT` in prose, and a guard that trips on prose is a guard
   * everyone learns to ignore.
   */
  const postRevisionEventStatements = readdirSync(migrationsDir)
    .filter((d) => !d.startsWith("."))
    .flatMap((d) => {
      try {
        return [readFileSync(join(migrationsDir, d, "migration.sql"), "utf8")];
      } catch {
        return [];
      }
    })
    .join("\n")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt.includes("PostRevisionEvent"));

  const sql = postRevisionEventStatements.join(";\n");

  it("the column is nullable with no DEFAULT — so legacy rows keep NULL", () => {
    // ⛳ `IF NOT EXISTS` IS OPTIONAL IN THESE TWO PATTERNS, AND DELIBERATELY SO.
    // The 2026-08-26 catch-up merge left two authorings of this migration in
    // one chain, so the later one was made idempotent to let an empty database
    // replay (`20260820180000`, and see
    // prisma/__tests__/migration-apply-order.adversarial.test.ts). That turned
    // `ADD COLUMN "x"` into `ADD COLUMN IF NOT EXISTS "x"` and broke these
    // matches. The PROPERTY is unchanged and still fully asserted: the column
    // is INTEGER, nullable, and carries no DEFAULT.
    expect(sql).toMatch(
      /ADD COLUMN\s+(?:IF NOT EXISTS\s+)?"revisionNumber"\s+INTEGER\s*(,|$)/m,
    );
    // A NOT NULL or a DEFAULT would either fail the migration outright or
    // stamp every pre-existing row with a fabricated round.
    expect(sql).not.toMatch(/"revisionNumber"\s+INTEGER\s+(NOT NULL|DEFAULT)/);
  });

  it("no migration ever backfills PostRevisionEvent.revisionNumber", () => {
    // `editRevisionCount` pre-dates this table and counted rounds nobody wrote
    // a row for, so a post can sit at count 4 with one ledger row. Numbering
    // that row would invent provenance that never existed.
    const backfills = postRevisionEventStatements.filter(
      (stmt) => /^UPDATE\s+"?PostRevisionEvent"?/i.test(stmt),
    );
    expect(backfills).toEqual([]);
    expect(sql).not.toMatch(/row_number\(\)/i);
  });

  it("the unique index constrains only numbered rows (Postgres NULLs are DISTINCT)", () => {
    // NULLS NOT DISTINCT would make every legacy row collide with every other
    // legacy row on the same post, which is why it must never be added here.
    // `IF NOT EXISTS` optional for the same reason as the column above.
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX (?:IF NOT EXISTS )?"PostRevisionEvent_scheduledPostId_revisionNumber_key"/,
    );
    expect(sql).not.toMatch(/NULLS NOT DISTINCT/i);
  });

  it("no reader coerces a NULL revisionNumber into 0 or 1", () => {
    // The whole meaning of NULL is lost the moment someone writes `?? 0`.
    // Scan the source tree rather than a single file: this rule binds every
    // future reader, not just the two writers that exist today.
    const roots = ["app", "lib", "components", "worker"];
    const offenders: string[] = [];

    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
          walk(full);
          continue;
        }
        if (!/\.tsx?$/.test(entry.name)) continue;
        const src = readFileSync(full, "utf8");
        if (!src.includes("revisionNumber")) continue;
        src.split("\n").forEach((line, i) => {
          const trimmed = line.trimStart();
          // Comments may spell the rule out; only real code counts.
          if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
          if (/revisionNumber\s*(\?\?|\|\|)\s*-?\d/.test(line)) {
            offenders.push(`${full}:${i + 1}: ${line.trim()}`);
          }
        });
      }
    };
    for (const root of roots) {
      try {
        walk(join(process.cwd(), root));
      } catch {
        // A root that does not exist in this tree is not a failure.
      }
    }

    expect(offenders).toEqual([]);
  });
});
