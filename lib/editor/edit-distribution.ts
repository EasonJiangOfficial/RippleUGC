/**
 * Distribution bucketing for the editor dashboard — PURE (no Prisma, no I/O).
 *
 * ═══ WHY THIS IS ITS OWN MODULE ════════════════════════════════════════════
 * The minimum-sample rule has to be enforced in exactly ONE place, and the two
 * sides that need it cannot import each other:
 *   - `lib/editor/dashboard.ts` computes the buckets, and imports Prisma.
 *   - the chart component decides between the chart and the "not enough data"
 *     state, and runs in the browser.
 * A pure module both can import is the only shape where `MIN_DISTRIBUTION_
 * SAMPLES` is a single constant rather than a number written down twice.
 *
 * ═══ WHY A MINIMUM AT ALL ══════════════════════════════════════════════════
 * A four-bucket histogram of three edits is not a distribution, it is three
 * dots drawn as a shape — every bar is a third of the chart, so the reader
 * infers a tendency from what is really individual variance. Below the floor
 * the caller says so plainly instead of drawing it.
 *
 * The floor is 5: at five samples one edit moves a bar by 20%, which is the
 * point where the outline starts describing the editor rather than the edit.
 */

/** One labelled bucket of a distribution. */
export interface DistributionBucket {
  label: string;
  count: number;
}

export interface Distribution {
  buckets: DistributionBucket[];
  /**
   * Number of observations the buckets partition. NOT the number of finished
   * edits: a DONE row whose duration cannot be resolved (missing stamps, clock
   * skew) contributes to `videosEdited` but not to a duration distribution.
   * Exposed so the surface can say "12 of 13 edits" instead of implying the
   * whole period is represented.
   */
  sampleCount: number;
}

/**
 * Below this many observations a distribution renders as an honest
 * "not enough data yet" instead of a chart. See the docblock above.
 */
export const MIN_DISTRIBUTION_SAMPLES = 5;

const HOUR_MS = 60 * 60 * 1000;

/**
 * Edit-duration buckets, in order, as `[label, upperBoundExclusiveMs]`. The
 * last bucket is open-ended. Half-open `[lower, upper)` throughout, so a
 * duration of EXACTLY one hour is "1–2h", never "< 1h" — the boundary belongs
 * to the bucket it opens.
 */
const DURATION_BUCKETS: readonly (readonly [string, number])[] = [
  ["< 1h", HOUR_MS],
  ["1–2h", 2 * HOUR_MS],
  ["2–3h", 3 * HOUR_MS],
  ["3h+", Number.POSITIVE_INFINITY],
];

/** The duration bucket labels, in render order. */
export const DURATION_BUCKET_LABELS: readonly string[] = DURATION_BUCKETS.map(
  ([label]) => label,
);

/**
 * Bucket resolved per-edit durations (ms) into the fixed duration ramp.
 *
 * Feed this the output of `resolveEditDurationMs` — the SAME resolver the
 * "Avg edit time" tile averages — so the histogram and the tile describe one
 * set of numbers, net of breaks, and cannot disagree about what an edit took.
 * `null`/non-finite/negative inputs are dropped and excluded from
 * `sampleCount`, matching how the average excludes them.
 */
export function bucketEditDurations(
  durationsMs: readonly (number | null | undefined)[],
): Distribution {
  const buckets = DURATION_BUCKETS.map(([label]) => ({ label, count: 0 }));
  let sampleCount = 0;

  for (const ms of durationsMs) {
    if (ms == null || !Number.isFinite(ms) || ms < 0) continue;
    sampleCount += 1;
    const index = DURATION_BUCKETS.findIndex(([, upper]) => ms < upper);
    // findIndex cannot miss — the last bound is Infinity — but a defaulted
    // index beats an undefined write if that ever stops being true.
    buckets[index === -1 ? buckets.length - 1 : index].count += 1;
  }

  return { buckets, sampleCount };
}

/** Revision-count bucket labels, in render order. */
export const REVISION_BUCKET_LABELS: readonly string[] = [
  "No revisions",
  "1 revision",
  "2+ revisions",
];

/**
 * Bucket per-edit revision-round counts.
 *
 * "Avg revisions 1.5" cannot distinguish "every edit needed 1.5 rounds"
 * (impossible) from "half the edits were clean and half needed three" — which
 * is the whole question an editor has about their own first-pass quality.
 * Negative/non-finite counts are dropped; the count is floored, since a
 * revision round is a whole event.
 */
export function bucketRevisionCounts(
  counts: readonly (number | null | undefined)[],
): Distribution {
  const buckets = REVISION_BUCKET_LABELS.map((label) => ({ label, count: 0 }));
  let sampleCount = 0;

  for (const raw of counts) {
    if (raw == null || !Number.isFinite(raw) || raw < 0) continue;
    sampleCount += 1;
    const n = Math.floor(raw);
    buckets[n >= 2 ? 2 : n].count += 1;
  }

  return { buckets, sampleCount };
}

/** An empty distribution with the given labels — the zero-rows case. */
export function emptyDistribution(labels: readonly string[]): Distribution {
  return { buckets: labels.map((label) => ({ label, count: 0 })), sampleCount: 0 };
}
