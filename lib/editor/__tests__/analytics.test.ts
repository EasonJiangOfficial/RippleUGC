/**
 * Unit tests for the pure editor-productivity math (`computeEditorProductivity`).
 *
 * Covered: per-editor grouping; videosEdited counts ALL DONE rows; avgEditMs is
 * the mean over DONE rows with BOTH stamps only (a DONE row missing a stamp is
 * excluded — no NaN); non-DONE rows ignored; an editor with no edits reports
 * 0 / null (not a crash, not NaN); empty inputs → []; the money-free shape
 * carries no earnings key; sort is videosEdited desc.
 */
import { describe, it, expect } from "vitest";
import {
  computeEditorProductivity,
  resolveEditDurationMs,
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
  it("counts twelve pool cuts once when the origin post is already DONE", () => {
    const origin = { ...done("ed-1", 0, 1000), id: "post-origin" };
    const out = computeEditorProductivity([origin], [editors[0]], [
      { editorUserId: "ed-1", scheduledPostId: "post-origin", deliveredVideoCount: 12 },
    ]);
    expect(out[0].videosEdited).toBe(12);
    expect(out[0].avgEditMs).toBe(1000);
  });

  it("counts standalone pool cuts with no planner post", () => {
    const out = computeEditorProductivity([], [editors[0]], [
      { editorUserId: "ed-1", scheduledPostId: null, deliveredVideoCount: 3 },
    ]);
    expect(out[0].videosEdited).toBe(3);
  });
  it("counts every mapped paid-batch cut once after all original posts are DONE", () => {
    const rows = ["post-0", "post-1", "post-2"].map(id => ({ ...done("ed-1", 0, 1000), id }));
    const out = computeEditorProductivity(rows, [editors[0]], [
      { editorUserId: "ed-1", scheduledPostId: "post-0", plannedPostIds: ["post-0", "post-1", "post-2"],
        deliveredVideoCount: 3 },
    ]);
    expect(out[0].videosEdited).toBe(3);
  });
  it("counts an old-client delivered single cut even when its new counter is zero", () => {
    const out = computeEditorProductivity([], [editors[0]], [
      { editorUserId: "ed-1", scheduledPostId: null, videoCount: 1,
        deliveredVideoCount: 0, deliveredAssetPath: "edit-deliveries/job/latest.mp4" },
    ]);
    expect(out[0].videosEdited).toBe(1);
  });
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

describe("resolveEditDurationMs · net of breaks (req F)", () => {
  it("prefers a positive stored editNetMs over the gross stamp delta", () => {
    // gross = 30 min, but net (after breaks) = 20 min → use net.
    const ms = resolveEditDurationMs({
      editStartedAt: new Date(0),
      editDoneAt: new Date(30 * 60_000),
      editNetMs: 20 * 60_000,
    });
    expect(ms).toBe(20 * 60_000);
  });

  it("falls back to gross for a legacy row with editNetMs 0", () => {
    const ms = resolveEditDurationMs({
      editStartedAt: new Date(0),
      editDoneAt: new Date(15 * 60_000),
      editNetMs: 0,
    });
    expect(ms).toBe(15 * 60_000);
  });

  it("returns net even when stamps are missing (survives a revision reset)", () => {
    const ms = resolveEditDurationMs({
      editStartedAt: null,
      editDoneAt: null,
      editNetMs: 12 * 60_000,
    });
    expect(ms).toBe(12 * 60_000);
  });

  it("returns null when neither net nor valid stamps exist", () => {
    expect(
      resolveEditDurationMs({ editStartedAt: null, editDoneAt: null }),
    ).toBeNull();
  });
});

describe("resolveEditDurationMs · F5 genuine-zero rule (breakCount disambiguates net 0)", () => {
  it("(netMs 5m, breakCount 0) → 5m (positive net is authoritative)", () => {
    expect(
      resolveEditDurationMs({
        editStartedAt: new Date(0),
        editDoneAt: new Date(60 * 60_000),
        editNetMs: 5 * 60_000,
        editBreakCount: 0,
      }),
    ).toBe(5 * 60_000);
  });

  it("(netMs 0, breakCount 2) → 0 (AUTHORITATIVE genuine all-break zero, NOT gross)", () => {
    // Gross stamps span 60m, but the whole session was breaks → real net is 0.
    // The pre-F5 resolver would have fallen back to 60m gross here (a bug).
    expect(
      resolveEditDurationMs({
        editStartedAt: new Date(0),
        editDoneAt: new Date(60 * 60_000),
        editNetMs: 0,
        editBreakCount: 2,
      }),
    ).toBe(0);
  });

  it("(netMs 0, breakCount 0, stamps 60m apart) → 60m gross (legacy/defaulted row)", () => {
    expect(
      resolveEditDurationMs({
        editStartedAt: new Date(0),
        editDoneAt: new Date(60 * 60_000),
        editNetMs: 0,
        editBreakCount: 0,
      }),
    ).toBe(60 * 60_000);
  });

  it("(netMs 0, breakCount 2) but NEGATIVE/missing stamps still returns the genuine 0 (net wins over stamps)", () => {
    expect(
      resolveEditDurationMs({
        editStartedAt: null,
        editDoneAt: null,
        editNetMs: 0,
        editBreakCount: 2,
      }),
    ).toBe(0);
  });

  it("(netMs 0, breakCount 0) with a NEGATIVE gross (clock skew) → null (excluded)", () => {
    expect(
      resolveEditDurationMs({
        editStartedAt: new Date(60 * 60_000),
        editDoneAt: new Date(0), // done before started
        editNetMs: 0,
        editBreakCount: 0,
      }),
    ).toBeNull();
  });
});

describe("computeEditorProductivity · averages net of breaks (req F)", () => {
  it("averages the NET durations, not the gross stamp deltas", () => {
    const rows: EditedPostRow[] = [
      // gross 40m / net 30m, and gross 20m / net 10m → mean net = 20m.
      { editedByUserId: "ed-1", editorState: "DONE", editStartedAt: new Date(0), editDoneAt: new Date(40 * 60_000), editNetMs: 30 * 60_000 },
      { editedByUserId: "ed-1", editorState: "DONE", editStartedAt: new Date(0), editDoneAt: new Date(20 * 60_000), editNetMs: 10 * 60_000 },
    ];
    const out = computeEditorProductivity(rows, [editors[0]]);
    expect(out[0].avgEditMs).toBe(20 * 60_000);
  });
});

describe("computeEditorProductivity · money-free", () => {
  it("the row shape carries no earnings/pay field", () => {
    const out = computeEditorProductivity([done("ed-1", 0, 60_000)], [editors[0]]);
    const keys = Object.keys(out[0]).join(" ").toLowerCase();
    expect(keys).not.toMatch(/pay|earn|payout|amount|money|price|revenue/);
  });
});
