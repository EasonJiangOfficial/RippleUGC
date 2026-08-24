/**
 * listRemovableRows — ⛔ THE LINE THE AGENT MAY NOT CROSS.
 *
 * This is the whole safety surface of "get rid of some". Everything the removal
 * card can ever offer comes out of this one query, so every rule that keeps the
 * agent away from a creator's work lives here and is pinned here:
 *
 *   1. ⛳ A ROW WITH FOOTAGE IS NEVER A CANDIDATE. `DELETE /api/posts/[id]`
 *      deletes the Supabase object for a row that has a video, and that cannot
 *      be undone. The agent may un-plan; it may never destroy footage.
 *   2. PUBLISHED / PARTIALLY_PUBLISHED / PUBLISHING never appear. The delete
 *      door already refuses them — offering them anyway would be a promise the
 *      door breaks.
 *   3. THE PAST IS A RECORD, NOT A PLAN.
 *   4. A ROW OUT AT AN EDITOR IS SOMEBODY ELSE'S WORK IN FLIGHT, and the
 *      predicate that says so is IMPORTED from lib/posts/editor-hold.ts rather
 *      than restated — which this file proves by feeding it the real shapes.
 *   5. ANOTHER USER'S ROWS ARE NOT REACHABLE, ever.
 *   6. NO ROW ID IS EVER PRINTED FOR THE MODEL. It gets a position and a date.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findManyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { scheduledPost: { findMany: findManyMock } },
}));

import {
  listRemovableRows,
  formatPlannerRowBlock,
  formatPlannerRowsNote,
  REMOVABLE_POST_STATUSES,
} from "@/lib/inspiration/ask-planner-rows";
import { MAX_ASK_PROPOSAL_ROWS } from "@/lib/inspiration/ask-proposal";
import { editorHoldReason } from "@/lib/posts/editor-hold";

const NOW = new Date("2026-08-22T12:00:00.000Z");

function row(over: Record<string, unknown> = {}) {
  return {
    id: "p1",
    scheduledAt: new Date("2026-08-25T09:00:00.000Z"),
    description: "film the phrasly hook",
    referenceVideoId: null,
    creativePhase: "NOT_STARTED",
    videoId: null,
    editedVideoId: null,
    ...over,
  };
}

/** The `where` clause the one query was built with. */
function whereClause(): Record<string, any> {
  return findManyMock.mock.calls.at(-1)![0].where;
}

beforeEach(() => {
  findManyMock.mockReset().mockResolvedValue([]);
});

describe("the query itself — rules the database enforces", () => {
  it("⛳ demands videoId: null, so a row with footage can never be a candidate", async () => {
    await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(whereClause().videoId).toBeNull();
  });

  it("admits ONLY SCHEDULED and PENDING_APPROVAL", async () => {
    await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(whereClause().status).toEqual({
      in: ["SCHEDULED", "PENDING_APPROVAL"],
    });
    // Named so the assertion above and the module agree by construction.
    expect([...REMOVABLE_POST_STATUSES]).toEqual([
      "SCHEDULED",
      "PENDING_APPROVAL",
    ]);
    for (const live of ["PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED"]) {
      expect(whereClause().status.in).not.toContain(live);
    }
  });

  it("demands a FUTURE scheduledAt — the past is a record, not a plan", async () => {
    await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(whereClause().scheduledAt).toEqual({ gt: NOW });
  });

  it("scopes to the asker, so another creator's rows are unreachable", async () => {
    await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(whereClause().userId).toBe("u1");
  });

  it("asks for the soonest rows first", async () => {
    await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(findManyMock.mock.calls.at(-1)![0].orderBy).toEqual({
      scheduledAt: "asc",
    });
  });
});

describe("the editor hold — rule 4, on the removal path", () => {
  it("⛔ drops a row that is OUT AT AN EDITOR", async () => {
    const held = row({ id: "held", creativePhase: "EDITING" });
    // The imported predicate agrees this row is held — the test is not carrying
    // its own copy of the rule.
    expect(editorHoldReason(held)).not.toBeNull();
    findManyMock.mockResolvedValue([held, row({ id: "free" })]);
    const rows = await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(rows.map((r) => r.id)).toEqual(["free"]);
  });

  it("⛔ drops a row with an UNACCEPTED editor cut waiting on it", async () => {
    const held = row({ id: "held", editedVideoId: "edit-1" });
    expect(editorHoldReason(held)).not.toBeNull();
    findManyMock.mockResolvedValue([held, row({ id: "free" })]);
    const rows = await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(rows.map((r) => r.id)).toEqual(["free"]);
  });

  it("keeps an ordinary unfilmed row", async () => {
    findManyMock.mockResolvedValue([row({ id: "free" })]);
    expect(
      (await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW)).map(
        (r) => r.id,
      ),
    ).toEqual(["free"]);
  });
});

describe("the cap", () => {
  it("returns at most MAX_ASK_PROPOSAL_ROWS even when the database has more", async () => {
    findManyMock.mockResolvedValue(
      Array.from({ length: MAX_ASK_PROPOSAL_ROWS * 2 }, (_, i) =>
        row({ id: `p${i}` }),
      ),
    );
    const rows = await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(rows).toHaveLength(MAX_ASK_PROPOSAL_ROWS);
  });

  it("over-fetches so held rows do not silently eat the whole allowance", async () => {
    await listRemovableRows("u1", 5, NOW);
    expect(findManyMock.mock.calls.at(-1)![0].take).toBeGreaterThan(5);
  });
});

describe("what the model is shown", () => {
  it("⛔ prints a POSITION and a date, never a row id", () => {
    const block = formatPlannerRowBlock(
      {
        scheduledAt: new Date("2026-08-25T09:00:00.000Z"),
        description: "film the phrasly hook",
        referenceVideoId: "trend-9",
      },
      3,
    );
    expect(block).toContain("[Planner row 3]");
    expect(block).toContain("2026-08-25T09:00:00.000Z");
    expect(block).toContain("reference video attached");
    expect(block).not.toContain("p1");
    expect(block).not.toContain("trend-9");
  });

  it("says so plainly when a row has no reference and no caption", () => {
    const block = formatPlannerRowBlock(
      {
        scheduledAt: new Date("2026-08-25T09:00:00.000Z"),
        description: "   ",
        referenceVideoId: null,
      },
      1,
    );
    expect(block).toContain("no caption yet");
    expect(block).toContain("no reference video");
  });

  it("adds NO prompt section at all when there is nothing removable", () => {
    expect(formatPlannerRowsNote([])).toBeUndefined();
  });

  it("tells the model what the list already excludes", () => {
    const note = formatPlannerRowsNote([row() as never]);
    expect(note).toContain("[Planner row 1]");
    expect(note).toMatch(/footage/);
    expect(note).toMatch(/editor/);
  });
});
