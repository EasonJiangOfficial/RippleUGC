/**
 * THE "ONE SOURCE PER NUMBER" GUARD.
 *
 * A chart and the tile above it showing the same quantity from two different
 * aggregations is a defect waiting to happen — the page has already shipped
 * one of those (the "Earned (30d)" label). These tests pin the structural
 * property that makes it impossible for the two distributions:
 *
 *   - the histogram bins EXACTLY the values `resolveEditDurationMs` produces,
 *     which is exactly what `computeEditorProductivity` averages into
 *     `overview.avgEditMs`;
 *   - the revision buckets count EXACTLY the `editRevisionCount ?? 0` values
 *     `computeAvgRevisionsPerVideo` sums into `overview.avgRevisionsPerVideo`.
 *
 * Both are proven by recomputing the tile from the SAME fixture with the
 * production functions and comparing, not by re-deriving the expectation by
 * hand (which would only prove this test agrees with itself).
 */
import { describe, it, expect } from "vitest";
import { buildEditDistributions } from "@/lib/editor/dashboard";
import {
  computeEditorProductivity,
  computeAvgRevisionsPerVideo,
  resolveEditDurationMs,
  type EditedPostRow,
} from "@/lib/editor/analytics";

const MIN = 60_000;
const HOUR = 60 * MIN;

function row(over: Partial<EditedPostRow>): EditedPostRow {
  return {
    editedByUserId: "ed1",
    editorState: "DONE",
    editStartedAt: null,
    editDoneAt: null,
    editRevisionCount: 0,
    editNetMs: 0,
    editBreakCount: 0,
    ...over,
  };
}

// Deliberately mixed: stored nets, a legacy row with only gross stamps, a
// genuine all-break zero, and one row whose duration cannot be resolved at all.
const ROWS: EditedPostRow[] = [
  row({ editNetMs: 40 * MIN, editBreakCount: 1, editRevisionCount: 0 }),
  row({ editNetMs: 95 * MIN, editBreakCount: 0, editRevisionCount: 1 }),
  row({ editNetMs: 2 * HOUR + 55 * MIN, editBreakCount: 2, editRevisionCount: 2 }),
  row({ editNetMs: 4 * HOUR, editBreakCount: 0, editRevisionCount: 0 }),
  // Legacy row: no stored net, so the gross stamp delta (75m) is authoritative.
  row({
    editNetMs: 0,
    editBreakCount: 0,
    editStartedAt: new Date("2026-08-01T09:00:00.000Z"),
    editDoneAt: new Date("2026-08-01T10:15:00.000Z"),
    editRevisionCount: 0,
  }),
  // Genuine all-break session: net 0 backed by a real break → a resolvable 0.
  row({ editNetMs: 0, editBreakCount: 3, editRevisionCount: 0 }),
  // UNRESOLVABLE: no stored net, no breaks to make the zero genuine, and no
  // stamps to fall back to. Counts as a finished video, not as a duration.
  row({ editNetMs: 0, editBreakCount: 0, editRevisionCount: 4 }),
];

describe("buildEditDistributions — edit-time histogram vs the Avg edit time tile", () => {
  it("bins exactly the durations the tile's mean is taken over", () => {
    const { editTimeDistribution } = buildEditDistributions(ROWS);
    const resolved = ROWS.map((r) => resolveEditDurationMs(r)).filter(
      (ms): ms is number => ms != null,
    );

    // Same population: nothing binned that the mean excluded, nothing excluded
    // that the mean counted.
    expect(editTimeDistribution.sampleCount).toBe(resolved.length);
    expect(
      editTimeDistribution.buckets.reduce((n, b) => n + b.count, 0),
    ).toBe(resolved.length);
  });

  it("excludes the unresolvable row from the histogram but NOT from videosEdited", () => {
    const { editTimeDistribution } = buildEditDistributions(ROWS);
    const [tile] = computeEditorProductivity(ROWS, [
      { userId: "ed1", name: null, email: "", image: null },
    ]);

    // 7 finished videos, 6 usable durations. The chart says "6 finished edits"
    // and the tile says 7 — that gap is real and is why sampleCount is
    // reported rather than assumed equal to videosEdited.
    expect(tile.videosEdited).toBe(7);
    expect(editTimeDistribution.sampleCount).toBe(6);
  });

  it("the mean of the binned values IS the tile's avgEditMs", () => {
    const [tile] = computeEditorProductivity(ROWS, [
      { userId: "ed1", name: null, email: "", image: null },
    ]);
    const resolved = ROWS.map((r) => resolveEditDurationMs(r)).filter(
      (ms): ms is number => ms != null,
    );
    const mean = resolved.reduce((a, b) => a + b, 0) / resolved.length;

    expect(tile.avgEditMs).toBe(mean);
  });

  it("lands each duration in the bucket its resolved (net-of-breaks) value implies", () => {
    const { editTimeDistribution } = buildEditDistributions(ROWS);
    // 0m + 40m → "< 1h" (2) · 75m + 95m → "1–2h" (2) · 2h55 → "2–3h" (1) · 4h → "3h+" (1)
    expect(editTimeDistribution.buckets.map((b) => b.count)).toEqual([2, 2, 1, 1]);
  });

  it("uses NET of breaks, not wall clock — a long break must not inflate a bucket", () => {
    // 5 hours of wall clock, 30 minutes of actual editing. The tile reports
    // the net, so the histogram must too, or the two describe different work.
    const netRow = row({
      editNetMs: 30 * MIN,
      editBreakCount: 4,
      editStartedAt: new Date("2026-08-01T09:00:00.000Z"),
      editDoneAt: new Date("2026-08-01T14:00:00.000Z"),
    });
    const { editTimeDistribution } = buildEditDistributions([netRow]);
    expect(editTimeDistribution.buckets[0].count).toBe(1); // "< 1h", not "3h+"
  });
});

describe("buildEditDistributions — revision histogram vs the Avg revisions tile", () => {
  it("counts every finished edit, so its sampleCount IS videosEdited", () => {
    const { revisionDistribution } = buildEditDistributions(ROWS);
    const [tile] = computeEditorProductivity(ROWS, [
      { userId: "ed1", name: null, email: "", image: null },
    ]);
    expect(revisionDistribution.sampleCount).toBe(tile.videosEdited);
  });

  it("partitions the same values the tile's mean sums", () => {
    const { revisionDistribution } = buildEditDistributions(ROWS);
    // 0,1,2,0,0,0,4 → four clean, one single, two multi.
    expect(revisionDistribution.buckets.map((b) => b.count)).toEqual([4, 1, 2]);
    expect(revisionDistribution.buckets.reduce((n, b) => n + b.count, 0)).toBe(
      ROWS.length,
    );
    expect(computeAvgRevisionsPerVideo(ROWS)).toBe(7 / ROWS.length);
  });

  it("an avg of 0.0 means EVERY sample is in the clean bucket, and the chart shows that", () => {
    // This is the case the owner called useless as a number: "0.0" and "all
    // seven edits went through clean" are the same fact, but only the second
    // one is legible. The equivalence is what makes the chart honest.
    const clean = ROWS.map((r) => ({ ...r, editRevisionCount: 0 }));
    const { revisionDistribution } = buildEditDistributions(clean);
    expect(computeAvgRevisionsPerVideo(clean)).toBe(0);
    expect(revisionDistribution.buckets[0].count).toBe(clean.length);
    expect(revisionDistribution.buckets[1].count).toBe(0);
    expect(revisionDistribution.buckets[2].count).toBe(0);
  });
});
