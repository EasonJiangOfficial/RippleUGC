/**
 * ONE definition of "really scheduled" — proven, not asserted.
 *
 * PR #1195 put the rule in `isTargetlessIncomplete` (JS, client-safe) and every
 * badge surface calls it. Every surface that COUNTS scheduled posts has to ask
 * the same question in SQL, where a JS predicate can't be called — so
 * `lib/posts/really-scheduled-where.ts` mirrors it as a Prisma where-clause.
 * Two spellings of one rule is exactly how the counts drift apart again.
 *
 * This test walks the EXPORTED where object with a small generic interpreter
 * and requires it to agree with the JS predicate on all 128 combinations of
 * the fields either one reads. Edit one side without the other and this fails.
 */
import { describe, it, expect } from "vitest";
import { isTargetlessIncomplete } from "@/lib/posts/targetless-status";
import {
  reallyScheduledWhere,
  PUBLISHABLE_ROW_CLAUSE,
} from "@/lib/posts/really-scheduled-where";

interface Candidate {
  status: string;
  videoId: string | null;
  targetCount: number;
  campaignId: string | null;
  ultraScriptDroppedAt: string | null;
  script: string | null;
  referenceVideoId: string | null;
  creativePhase: string;
}

/**
 * Minimal Prisma-where interpreter: enough of the language for the clause under
 * test (`AND` / `OR` / scalar equality / `{ not }` / `targets: some|none`), and
 * it THROWS on anything it doesn't understand rather than silently passing —
 * a where-clause that grows a construct this can't read must come back here.
 */
function matches(where: Record<string, unknown>, row: Candidate): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (key === "AND") {
      const clauses = Array.isArray(expected) ? expected : [expected];
      return clauses.every((c) => matches(c as Record<string, unknown>, row));
    }
    if (key === "OR") {
      const clauses = expected as Array<Record<string, unknown>>;
      return clauses.some((c) => matches(c, row));
    }
    if (key === "targets") {
      const rel = expected as Record<string, unknown>;
      if ("some" in rel) return row.targetCount > 0;
      if ("none" in rel) return row.targetCount === 0;
      throw new Error(`unsupported targets filter: ${JSON.stringify(rel)}`);
    }
    const actual = (row as unknown as Record<string, unknown>)[key];
    if (actual === undefined) throw new Error(`row has no field '${key}'`);
    if (expected !== null && typeof expected === "object") {
      const op = expected as Record<string, unknown>;
      if ("not" in op) return actual !== op.not;
      throw new Error(`unsupported operator: ${JSON.stringify(op)}`);
    }
    return actual === expected;
  });
}

/** All 128 combinations of every field either implementation reads. */
function allCandidates(): Candidate[] {
  const out: Candidate[] = [];
  for (const status of ["SCHEDULED", "PUBLISHED"]) {
    for (const videoId of [null, "vid-1"]) {
      for (const targetCount of [0, 2]) {
        for (const campaignId of [null, "camp-1"]) {
          for (const script of [null, "a script"]) {
            for (const referenceVideoId of [null, "ref-1"]) {
              for (const creativePhase of ["NOT_STARTED", "EDITING"]) {
                out.push({
                  status,
                  videoId,
                  targetCount,
                  campaignId,
                  ultraScriptDroppedAt: null,
                  script,
                  referenceVideoId,
                  creativePhase,
                });
              }
            }
          }
        }
      }
    }
  }
  return out;
}

describe("reallyScheduledWhere — the SQL mirror of PR #1195's predicate", () => {
  it("agrees with isTargetlessIncomplete on every combination of the fields they read", () => {
    const where = reallyScheduledWhere() as Record<string, unknown>;
    const disagreements = allCandidates().filter((row) => {
      const sql = matches(where, row);
      const js = row.status === "SCHEDULED" && !isTargetlessIncomplete(row);
      return sql !== js;
    });
    expect(disagreements).toEqual([]);
  });

  it("still agrees when the marker is the Ultra script-drop timestamp", () => {
    const where = reallyScheduledWhere() as Record<string, unknown>;
    const row: Candidate = {
      status: "SCHEDULED",
      videoId: null,
      targetCount: 0,
      campaignId: null,
      ultraScriptDroppedAt: "2026-08-01T00:00:00.000Z",
      script: null,
      referenceVideoId: null,
      creativePhase: "NOT_STARTED",
    };
    expect(isTargetlessIncomplete(row)).toBe(false);
    expect(matches(where, row)).toBe(true);
  });

  it("[negative] a finished video with zero targets is NOT counted, marker or no marker", () => {
    const where = reallyScheduledWhere() as Record<string, unknown>;
    const row: Candidate = {
      status: "SCHEDULED",
      videoId: "vid-1",
      targetCount: 0,
      campaignId: "camp-1",
      ultraScriptDroppedAt: null,
      script: "yes",
      referenceVideoId: "ref-1",
      creativePhase: "EDITING",
    };
    expect(isTargetlessIncomplete(row)).toBe(true);
    expect(matches(where, row)).toBe(false);
  });

  it("[negative] never counts a non-SCHEDULED row, however complete it is", () => {
    const where = reallyScheduledWhere() as Record<string, unknown>;
    const row: Candidate = {
      status: "PUBLISHED",
      videoId: "vid-1",
      targetCount: 3,
      campaignId: "camp-1",
      ultraScriptDroppedAt: null,
      script: null,
      referenceVideoId: null,
      creativePhase: "POSTED",
    };
    expect(matches(where, row)).toBe(false);
  });

  it("merges caller scoping without clobbering an existing AND or the status", () => {
    const where = reallyScheduledWhere({
      campaignId: "camp-1",
      AND: [{ userId: "user-1" }],
    }) as Record<string, unknown>;

    expect(where.status).toBe("SCHEDULED");
    expect(where.campaignId).toBe("camp-1");
    expect(where.AND).toEqual([{ userId: "user-1" }, PUBLISHABLE_ROW_CLAUSE]);
  });
});
