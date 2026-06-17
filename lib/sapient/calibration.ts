/**
 * Sapient view-outlook calibration model.
 *
 * Fitted 2026-06-12 from a backtest of 203 real RippleUGC video scans
 * (scripts/output/sapient/analysis-report.json, ~$106 of Sapient credits). A
 * ridge regression over 12 standardized features predicting
 * `log2(performance multiple)` = `log2(views / creator's median views)`.
 *
 * HONESTY GATE (holdout n=40): a PRECISE view-range FAILED — Spearman 0.35
 * (< 0.40) and within-1-band 62% (< 70%). So we ship ONLY the coarse 3-tier
 * outlook (90% within one tier; top-third vs bottom-third predictions =
 * 3.24× vs 0.96× actual median multiple), NEVER a precise number. Refit at
 * ~500 scans (production scans accumulate as training data).
 *
 * `CALIBRATION_VERSION` is stamped on every prediction so a future refit stays
 * forward-compatible (old predictions keep their version; new ones get the new
 * model). Weights/standardization are DATA, not logic — a refit only swaps the
 * numbers below + bumps the version.
 */

export const CALIBRATION_VERSION = "2026-06-12-ridge-v1" as const;

/** The 3-tier view outlook (the only view signal that passed the honesty gate). */
export type ViewOutlookTier = "under" | "around" | "above";

export interface CalibrationModel {
  version: string;
  /** Feature names, in the index order of `mu`/`sd`. */
  features: readonly string[];
  /** Standardization mean per feature (same order as `features`). */
  mu: readonly number[];
  /** Standardization stddev per feature (same order as `features`). */
  sd: readonly number[];
  /** Ridge weight per feature, applied to the STANDARDIZED value. */
  weights: Readonly<Record<string, number>>;
  /** Bias term (= training mean of the log2-multiple target). */
  intercept: number;
  /**
   * log2(multiple) tier edges. pred < under → "under" (<0.75× median);
   * under ≤ pred < above → "around" (0.75–2×); pred ≥ above → "above" (>2×).
   */
  tierEdges: { under: number; above: number };
}

export const VIEW_OUTLOOK_MODEL: CalibrationModel = {
  version: CALIBRATION_VERSION,
  features: [
    "att_volatility",
    "dead_zone_frac",
    "duration",
    "ending_lift",
    "hook_attention",
    "hook_decay",
    "pct_emotion",
    "pct_manipulation",
    "pct_surprise",
    "peak_placement",
    "raw_emotion",
    "raw_manipulation",
  ],
  mu: [
    1.7498074614686274, 0.03611535406209117, 27.1840490797546,
    -2.065360120208211, 54.854805725971374, -0.15787321063394727,
    26.678303866939384, 30.97380449397364, 12.11669368984609,
    0.1383472459280788, 56.295923496071545, 46.703162694689894,
  ],
  sd: [
    2.109085226525681, 0.09860249745160811, 16.577477242821587,
    3.2675264550181087, 5.2360812107073365, 0.6259098714514463,
    1.9684544999217777, 12.670549596165394, 8.818394263355323,
    0.2693490290067631, 1.3744120572504699, 1.6929564427759787,
  ],
  weights: {
    att_volatility: 1.1967,
    dead_zone_frac: -0.1378,
    duration: 0.5918,
    ending_lift: 1.0861,
    hook_attention: -0.2615,
    hook_decay: -0.1809,
    pct_emotion: 0.1948,
    pct_manipulation: -0.0163,
    pct_surprise: -0.0542,
    peak_placement: 0.0179,
    raw_emotion: -0.2815,
    raw_manipulation: 0.3013,
  },
  intercept: 1.0155,
  // log2(0.75) ≈ -0.415 (the under/around edge), log2(2) = 1.0 (around/above).
  tierEdges: { under: Math.log2(0.75), above: Math.log2(2) },
};

/**
 * The empirically-observed median performance multiples by predicted tier
 * (analysis-report.json coarseEval) — used to phrase the outlook honestly
 * ("creators with this profile typically land around X× their median").
 */
export const TIER_TYPICAL_MULTIPLE: Record<ViewOutlookTier, number> = {
  under: 0.96,
  around: 1.4,
  above: 3.24,
};
