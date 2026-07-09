/**
 * ADVERSARIAL: the community/self "average edit time" MUST be net-of-breaks and
 * MUST survive a revision cycle nulling the stamps. Pins the EXACT mean over a
 * mixed batch (stored-net rows + legacy gross-fallback rows + an excluded row),
 * proving the excluded row is still COUNTED but never pollutes the average.
 */
import { describe, it, expect } from "vitest";
import {
  computeEditorProductivity,
  computeAvgRevisionsPerVideo,
  type EditedPostRow,
  type EditorMeta,
} from "@/lib/editor/analytics";

const MIN = 60_000;
const ed: EditorMeta = { userId: "ed-1", name: "Ann", email: "a@x.com", image: null };

describe("avg edit time · net-of-breaks over a mixed batch (req F, req G overview)", () => {
  it("averages stored NET (not gross) + legacy gross fallback, EXCLUDES a stampless legacy row, but COUNTS it", () => {
    const rows: EditedPostRow[] = [
      // stored net 30m (gross would be 50m) → contributes 30m
      { editedByUserId: "ed-1", editorState: "DONE", editStartedAt: new Date(0), editDoneAt: new Date(50 * MIN), editNetMs: 30 * MIN },
      // legacy row: net 0 → falls back to gross 10m → contributes 10m
      { editedByUserId: "ed-1", editorState: "DONE", editStartedAt: new Date(0), editDoneAt: new Date(10 * MIN), editNetMs: 0 },
      // legacy DONE with NO stamps and net 0 → cannot derive → EXCLUDED from mean
      { editedByUserId: "ed-1", editorState: "DONE", editStartedAt: null, editDoneAt: null, editNetMs: 0 },
    ];
    const out = computeEditorProductivity(rows, [ed]);
    expect(out[0].videosEdited).toBe(3); // all three DONE rows counted
    expect(out[0].avgEditMs).toBe(20 * MIN); // mean of 30m & 10m ONLY
  });

  it("a revision-reset row (stamps null, stored net > 0) still contributes its NET to the mean", () => {
    const rows: EditedPostRow[] = [
      // stamps were nulled by a new feedback round but net was persisted at finish
      { editedByUserId: "ed-1", editorState: "DONE", editStartedAt: null, editDoneAt: null, editNetMs: 12 * MIN },
      { editedByUserId: "ed-1", editorState: "DONE", editStartedAt: new Date(0), editDoneAt: new Date(8 * MIN), editNetMs: 8 * MIN },
    ];
    const out = computeEditorProductivity(rows, [ed]);
    expect(out[0].avgEditMs).toBe(10 * MIN); // (12 + 8) / 2
  });
});

describe("avgRevisionsPerVideo", () => {
  it("means editRevisionCount across rows, null on empty", () => {
    expect(
      computeAvgRevisionsPerVideo([
        { editRevisionCount: 0 },
        { editRevisionCount: 3 },
      ]),
    ).toBe(1.5);
    expect(computeAvgRevisionsPerVideo([])).toBeNull();
  });
});
