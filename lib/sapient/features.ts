/**
 * Sapient scan → feature vector. A faithful TS port of `scripts/sapient-analyze.py`
 * `extract()` so production scoring reproduces the backtest exactly.
 *
 * Two feature families:
 *  - per-lens averages: `pct_<lens>` (mean benchmark PERCENTILE, the signal —
 *    raw scores are compressed 40–70) and `raw_<lens>` (mean raw score).
 *  - temporal shape (the real predictors of overperformance): hook strength /
 *    decay, dead-zone fraction, peak placement, ending lift, volatility,
 *    duration.
 *
 * Pure + deterministic — no I/O, no randomness.
 */

export const LENSES = [
  "attention",
  "purchase_intent",
  "manipulation",
  "emotion",
  "cognitive_effort",
  "memory",
  "surprise",
] as const;

export type Lens = (typeof LENSES)[number];

/** One per-second row of a scan timeline (subset we read). */
export interface TimelinePoint {
  scores?: Partial<Record<Lens, number | null>> | null;
  benchmark?: Partial<
    Record<Lens, { percentile?: number | null } | null>
  > | null;
}

/** The extracted feature bag, keyed by feature name (model looks up by name). */
export type SapientFeatures = Record<string, number>;

function mean(xs: readonly number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

/** Population standard deviation (ddof=0), matching numpy `.std()`. */
function std(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

function argmax(xs: readonly number[]): number {
  let best = 0;
  for (let i = 1; i < xs.length; i++) if (xs[i] > xs[best]) best = i;
  return best;
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Extract the feature vector from a scan timeline. Returns `null` when the
 * timeline is too short to be meaningful (< 4 seconds with attention scores) —
 * mirrors the Python guard, so such scans get insights but no view outlook.
 */
export function extractFeatures(
  timeline: readonly TimelinePoint[] | null | undefined,
): SapientFeatures | null {
  const tl = timeline ?? [];
  const dur = tl.length;
  if (dur === 0) return null;

  const feats: SapientFeatures = {};

  for (const lens of LENSES) {
    const pct = tl
      .map((t) => t.benchmark?.[lens]?.percentile)
      .filter(isNum);
    const raw = tl.map((t) => t.scores?.[lens]).filter(isNum);
    // pct falls back to raw mean (compressed but better than nothing); raw
    // falls back to the neutral midpoint 50.
    feats[`pct_${lens}`] = pct.length ? mean(pct) : raw.length ? mean(raw) : 50;
    feats[`raw_${lens}`] = raw.length ? mean(raw) : 50;
  }

  const att = tl.map((t) => t.scores?.attention).filter(isNum);
  if (att.length < 4) return null;

  const meanAtt = mean(att);
  const hook = mean(att.slice(0, 3));
  feats.hook_attention = hook;
  feats.hook_decay = dur >= 8 ? mean(att.slice(3, 8)) - hook : 0;
  feats.dead_zone_frac =
    att.filter((v) => v < meanAtt - 5).length / att.length;
  feats.peak_placement = argmax(att) / Math.max(1, dur - 1);
  feats.ending_lift = mean(att.slice(-3)) - meanAtt;
  feats.att_volatility = std(att);
  feats.duration = dur;

  return feats;
}
