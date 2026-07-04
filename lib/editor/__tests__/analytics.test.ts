/**
 * Unit tests for the pure editor-productivity math (`computeEditorProductivity`).
 *
 * Covered: per-editor grouping; videosEdited counts ALL DONE rows; avgEditMs is
 * the mean over DONE rows with BOTH stamps only (a DONE row missing a stamp is
 * excluded — no NaN); non-DONE rows ignored; an editor with no edits reports
 * 0 / null (not a crash, not NaN); empty inputs → []; the money-free shape
 * carries no earnings key; sort is videosEdited desc.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn(), count: vi.fn() },
  brandTeamMember: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  computeEditorProductivity,
  getEditorSelfPerformance,
  type EditedPostRow,
  type EditorMeta,
} from "@/lib/editor/analytics";

const editors: EditorMeta[] = [
  { userId: "ed-1", name: "Ann", email: "ann@x.com", image: null },
  { userId: "ed-2", name: "Bo", email: "bo@x.com", image: null },
];

function done(
  editedByUserId: string,
  startedMs: number | null,
  doneMs: number | null,
): EditedPostRow {
  return {
    editedByUserId,
    editorState: "DONE",
    editStartedAt: startedMs == null ? null : new Date(startedMs),
    editDoneAt: doneMs == null ? null : new Date(doneMs),
  };
}

describe("computeEditorProductivity · counts + averages", () => {
  it("counts DONE rows per editor and averages ONLY both-stamped rows", () => {
    const rows: EditedPostRow[] = [
      // ed-1: two fully-stamped (10 min & 30 min) + one missing start stamp.
      done("ed-1", 0, 10 * 60_000),
      done("ed-1", 0, 30 * 60_000),
      done("ed-1", null, 5 * 60_000), // missing start → excluded from avg, counted
      // ed-2: one fully-stamped (20 min).
      done("ed-2", 0, 20 * 60_000),
    ];
    const out = computeEditorProductivity(rows, editors);

    const ann = out.find((e) => e.userId === "ed-1")!;
    expect(ann.videosEdited).toBe(3); // all DONE rows counted
    expect(ann.avgEditMs).toBe(20 * 60_000); // mean of 10 & 30 only

    const bo = out.find((e) => e.userId === "ed-2")!;
    expect(bo.videosEdited).toBe(1);
    expect(bo.avgEditMs).toBe(20 * 60_000);
  });

  it("a DONE row missing BOTH stamps is counted but never NaN in the avg", () => {
    const rows = [done("ed-1", null, null)];
    const out = computeEditorProductivity(rows, [editors[0]]);
    expect(out[0].videosEdited).toBe(1);
    expect(out[0].avgEditMs).toBeNull();
  });

  it("ignores non-DONE rows entirely", () => {
    const rows: EditedPostRow[] = [
      { editedByUserId: "ed-1", editorState: "IN_PROGRESS", editStartedAt: new Date(0), editDoneAt: null },
      { editedByUserId: "ed-1", editorState: "NOT_STARTED", editStartedAt: null, editDoneAt: null },
    ];
    const out = computeEditorProductivity(rows, [editors[0]]);
    expect(out[0].videosEdited).toBe(0);
    expect(out[0].avgEditMs).toBeNull();
  });

  it("drops rows whose duration is negative (clock skew) from the avg", () => {
    const rows = [done("ed-1", 10 * 60_000, 0)]; // done before started
    const out = computeEditorProductivity(rows, [editors[0]]);
    expect(out[0].videosEdited).toBe(1);
    expect(out[0].avgEditMs).toBeNull();
  });
});

describe("computeEditorProductivity · edges", () => {
  it("an editor with no edits reports 0 / null (still present)", () => {
    const out = computeEditorProductivity([], editors);
    expect(out).toHaveLength(2);
    for (const e of out) {
      expect(e.videosEdited).toBe(0);
      expect(e.avgEditMs).toBeNull();
    }
  });

  it("empty editors → []", () => {
    expect(computeEditorProductivity([done("ed-1", 0, 1000)], [])).toEqual([]);
  });

  it("ignores DONE rows credited to an unknown editor", () => {
    const out = computeEditorProductivity(
      [done("ghost", 0, 60_000)],
      [editors[0]],
    );
    expect(out[0].videosEdited).toBe(0);
  });

  it("sorts by videosEdited desc", () => {
    const rows = [
      done("ed-2", 0, 60_000),
      done("ed-2", 0, 60_000),
      done("ed-1", 0, 60_000),
    ];
    const out = computeEditorProductivity(rows, editors);
    expect(out.map((e) => e.userId)).toEqual(["ed-2", "ed-1"]);
  });
});

describe("computeEditorProductivity · money-free", () => {
  it("the row shape carries no earnings/pay field", () => {
    const out = computeEditorProductivity([done("ed-1", 0, 60_000)], [editors[0]]);
    const keys = Object.keys(out[0]).join(" ").toLowerCase();
    expect(keys).not.toMatch(/pay|earn|payout|amount|money|price|revenue/);
  });
});


describe("getEditorSelfPerformance", () => {
  beforeEach(() => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    mockPrisma.scheduledPost.count.mockResolvedValue(0);
  });

  it("short-circuits on empty assignments (no DB read)", async () => {
    const out = await getEditorSelfPerformance("ed1", []);
    expect(out).toEqual({
      videosEdited: 0,
      avgEditMs: null,
      inProgress: 0,
      assignedStudents: 0,
    });
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("scopes DONE rows to the acting editor and assigned creators", async () => {
    await getEditorSelfPerformance("ed1", ["cA", "cB"]);
    const where = mockPrisma.scheduledPost.findMany.mock.calls[0][0].where;
    expect(where.editedByUserId).toBe("ed1");
    expect(where.editorState).toBe("DONE");
    expect(where.userId).toEqual({ in: ["cA", "cB"] });
  });

  it("returns a money-free productivity shape", async () => {
    const out = await getEditorSelfPerformance("ed1", ["cA"]);
    expect(JSON.stringify(out).toLowerCase()).not.toMatch(/pay|earn|payout/);
  });
});
