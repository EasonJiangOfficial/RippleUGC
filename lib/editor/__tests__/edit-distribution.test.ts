/**
 * Bucket maths for the editor dashboard histograms.
 *
 * Boundaries get their own assertions because an off-by-one here is invisible:
 * a bucketer that puts a 60-minute edit in "< 1h" still draws a plausible
 * chart, and nothing downstream can tell. Every edge is pinned from both
 * sides.
 */
import { describe, it, expect } from "vitest";
import {
  bucketEditDurations,
  bucketRevisionCounts,
  emptyDistribution,
  DURATION_BUCKET_LABELS,
  REVISION_BUCKET_LABELS,
  MIN_DISTRIBUTION_SAMPLES,
} from "@/lib/editor/edit-distribution";

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Label of the bucket a single duration lands in. */
function bucketOf(ms: number): string {
  const { buckets } = bucketEditDurations([ms]);
  const hit = buckets.filter((b) => b.count === 1);
  expect(hit).toHaveLength(1);
  return hit[0].label;
}

describe("bucketEditDurations", () => {
  it("puts a 90-minute edit in the 1-2h bucket", () => {
    expect(bucketOf(90 * MIN)).toBe("1–2h");
  });

  it("treats every boundary as half-open [lower, upper) — the edge opens the bucket it starts", () => {
    // Below each edge …
    expect(bucketOf(0)).toBe("< 1h");
    expect(bucketOf(HOUR - 1)).toBe("< 1h");
    expect(bucketOf(2 * HOUR - 1)).toBe("1–2h");
    expect(bucketOf(3 * HOUR - 1)).toBe("2–3h");
    // … and exactly ON each edge, which is the case that silently breaks.
    expect(bucketOf(HOUR)).toBe("1–2h");
    expect(bucketOf(2 * HOUR)).toBe("2–3h");
    expect(bucketOf(3 * HOUR)).toBe("3h+");
  });

  it("keeps the open-ended last bucket open", () => {
    expect(bucketOf(11 * HOUR)).toBe("3h+");
  });

  it("counts every sample exactly once — the buckets partition the input", () => {
    const durations = [10 * MIN, 45 * MIN, HOUR, 95 * MIN, 2 * HOUR, 7 * HOUR];
    const { buckets, sampleCount } = bucketEditDurations(durations);

    expect(sampleCount).toBe(durations.length);
    expect(buckets.reduce((n, b) => n + b.count, 0)).toBe(durations.length);
    expect(buckets.map((b) => b.label)).toEqual([...DURATION_BUCKET_LABELS]);
    expect(buckets.map((b) => b.count)).toEqual([2, 2, 1, 1]);
  });

  it("DROPS unresolvable durations instead of binning them as zero", () => {
    // `resolveEditDurationMs` returns null for a DONE row with a missing stamp
    // or clock skew, and the "Avg edit time" tile excludes those from its mean.
    // Binning them at 0 would put phantom edits in "< 1h" and make the chart
    // disagree with the tile it sits under.
    const { buckets, sampleCount } = bucketEditDurations([
      null,
      undefined,
      Number.NaN,
      -1,
      30 * MIN,
    ]);
    expect(sampleCount).toBe(1);
    expect(buckets[0].count).toBe(1);
    expect(buckets.reduce((n, b) => n + b.count, 0)).toBe(1);
  });

  it("returns all-zero buckets, not an empty array, for no input", () => {
    // The chart still needs its axis categories to exist; the ZERO sampleCount
    // is what drives the empty state, never a missing bucket list.
    const { buckets, sampleCount } = bucketEditDurations([]);
    expect(sampleCount).toBe(0);
    expect(buckets).toHaveLength(DURATION_BUCKET_LABELS.length);
    expect(buckets.every((b) => b.count === 0)).toBe(true);
  });
});

describe("bucketRevisionCounts", () => {
  it("splits clean edits from revised ones and lumps 2+", () => {
    const { buckets, sampleCount } = bucketRevisionCounts([0, 0, 0, 1, 2, 5]);
    expect(sampleCount).toBe(6);
    expect(buckets.map((b) => b.label)).toEqual([...REVISION_BUCKET_LABELS]);
    expect(buckets.map((b) => b.count)).toEqual([3, 1, 2]);
  });

  it("counts EVERY row, including zero-revision ones", () => {
    // Unlike durations, a revision count is never unresolvable — the column
    // defaults to 0 — so sampleCount must equal the row count. That is what
    // makes it comparable with `videosEdited` on the tile beside it.
    const { sampleCount } = bucketRevisionCounts([0, 0, 0]);
    expect(sampleCount).toBe(3);
  });

  it("floors a fractional count rather than dropping it", () => {
    expect(bucketRevisionCounts([1.9]).buckets.map((b) => b.count)).toEqual([0, 1, 0]);
  });

  it("drops negative / non-finite counts", () => {
    const { sampleCount } = bucketRevisionCounts([-1, Number.NaN, null, undefined]);
    expect(sampleCount).toBe(0);
  });
});

describe("the minimum-sample floor", () => {
  it("is a single exported constant, so the server and the chart cannot drift", () => {
    // If this ever needs changing, it changes HERE and both sides follow. The
    // value is asserted so a silent edit shows up as a failing test rather
    // than as a quietly different chart.
    expect(MIN_DISTRIBUTION_SAMPLES).toBe(5);
  });
});

describe("emptyDistribution", () => {
  it("labels the buckets without inventing samples", () => {
    const d = emptyDistribution(REVISION_BUCKET_LABELS);
    expect(d.sampleCount).toBe(0);
    expect(d.buckets.map((b) => b.label)).toEqual([...REVISION_BUCKET_LABELS]);
    expect(d.buckets.every((b) => b.count === 0)).toBe(true);
  });
});
