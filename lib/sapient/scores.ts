/**
 * Sapient scan → RippleUGC scores. Pure + versioned; weights/tables are DATA
 * (calibration.ts), not logic.
 *
 * Honesty contract (from the backtest verdict):
 *  - VIEW OUTLOOK is the only thing with real predictive signal, and only
 *    coarsely — a 3-tier outlook (under/around/above the creator's median),
 *    never a precise view number. It comes from the fitted ridge model.
 *  - The four "brain-response" readouts (engagement, buyIntent, conversion,
 *    virality-feel) are DESCRIPTIVE benchmark-percentile mappings — how the
 *    audience brain responds vs Sapient's corpus — NOT view predictions. Lens
 *    AVERAGES carried ~no view signal in the backtest, so we never imply they
 *    predict performance; the view outlook is the single performance claim.
 */
import {
  VIEW_OUTLOOK_MODEL,
  TIER_TYPICAL_MULTIPLE,
  type CalibrationModel,
  type ViewOutlookTier,
} from "./calibration";
import type { SapientFeatures } from "./features";

export interface ViewOutlook {
  tier: ViewOutlookTier;
  /**
   * Boundary softening (Codex review): when the prediction is within ±0.1 of a
   * tier edge, the UI shows "Around, leaning below/above" instead of hard-
   * flipping on single-scan noise. Null when comfortably inside a tier.
   */
  leaning: "below" | "above" | null;
  /** Predicted log2(performance multiple) — INTERNAL/audit only; never shown. */
  logMultiple: number;
  /** Typical actual multiple for this tier (internal — never surface 2^pred). */
  typicalMultiple: number;
  calibrationVersion: string;
}

const clamp = (x: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, x));

/** ± window around a tier edge that triggers the "leaning" soft label. */
const LEAN_WINDOW = 0.1;

/**
 * Predict the coarse 3-tier view outlook from the extracted features using the
 * fitted ridge model: standardize each kept feature, dot with weights, add the
 * intercept → log2(multiple), then bucket into the 3 tiers. The continuous
 * value is INTERNAL — we never surface 2^pred (the precise band failed the
 * honesty gate); only the tier (+ a soft "leaning" near edges) is shown.
 */
export function predictViewOutlook(
  features: SapientFeatures,
  model: CalibrationModel = VIEW_OUTLOOK_MODEL,
): ViewOutlook {
  let acc = model.intercept;
  model.features.forEach((name, i) => {
    const x = features[name];
    if (typeof x !== "number" || !Number.isFinite(x)) return; // skip missing
    const z = (x - model.mu[i]) / model.sd[i];
    acc += z * (model.weights[name] ?? 0);
  });

  const tier: ViewOutlookTier =
    acc < model.tierEdges.under
      ? "under"
      : acc < model.tierEdges.above
        ? "around"
        : "above";

  // Soften near edges so noise doesn't flip the label.
  let leaning: "below" | "above" | null = null;
  if (tier === "around") {
    if (acc - model.tierEdges.under <= LEAN_WINDOW) leaning = "below";
    else if (model.tierEdges.above - acc <= LEAN_WINDOW) leaning = "above";
  }

  return {
    tier,
    leaning,
    logMultiple: acc,
    typicalMultiple: TIER_TYPICAL_MULTIPLE[tier],
    calibrationVersion: model.version,
  };
}

// ── Descriptive brain-response readouts (benchmark percentiles, 0–100) ───────
//
// These are NOT performance predictions — they describe how the audience brain
// responds vs Sapient's corpus. `pct_<lens>` is the mean benchmark percentile.

export interface BrainScores {
  /**
   * "Hook & Hold" — how strongly the video hooks then HOLDS attention. Unlike
   * the old lens-average "engagement" (0.7·attention + 0.3·emotion), which had
   * ~zero correlation with actual views (backtest rho 0.015), this is built from
   * the temporal attention-SHAPE features that DO correlate with reach, so a
   * hooky/dynamic video scores high. See hookHoldScore() below.
   */
  hookHold: number;
  /** Purchase-intent benchmark percentile (descriptive). */
  buyIntent: number;
  /**
   * Persuasion intensity — manipulation benchmark percentile (descriptive
   * CONTEXT, not a penalty). Per the backtest, manipulation correlates
   * POSITIVELY with views (+0.205), so we surface it as a "persuasion is doing
   * work" cue, never as a conversion discount (Codex review).
   */
  persuasion: number;
}

function pct(features: SapientFeatures, lens: string): number {
  const v = features[`pct_${lens}`];
  return typeof v === "number" && Number.isFinite(v) ? clamp(v, 0, 100) : 50;
}

/**
 * Hook & Hold v1 — fitted on the 203-scan backtest (scripts/sapient-hookhold.ts).
 * Holdout/5-fold-CV Spearman rho ~0.18–0.20 vs actual view multiple, vs 0.015
 * for the old lens-average engagement — a ~12× lift, and the most-viral band
 * (>10× the creator's median) averages ~63/100 here vs ~42–46 for the rest.
 *
 * Built ONLY from temporal attention-shape features with a STABLE positive
 * view-signal in-sample: a strong hook, dynamic (volatile) attention, low
 * post-hook decay, no over-lifted ending. Standardized with the backtest mu/sd,
 * combined, then mapped to a 0–100 percentile via the backtest's normal fit.
 * Constants are calibration DATA — refit as production scans accumulate.
 */
const HOOK_HOLD = {
  mu: { hook_attention: 54.4729, att_volatility: 1.7659, hook_decay: -0.1862, ending_lift: -2.1069 },
  sd: { hook_attention: 5.6898, att_volatility: 2.2233, hook_decay: 0.6302, ending_lift: 3.4235 },
  rawSd: 2.5206,
} as const;

/** Standard normal CDF via the Abramowitz–Stegun erf approximation → 0..1. */
function normCdf(z: number): number {
  const x = z / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-x * x));
  return 0.5 * (1 + (x >= 0 ? y : -y));
}

function hookHoldScore(f: SapientFeatures): number {
  const z = (k: keyof typeof HOOK_HOLD.mu): number => {
    const v = f[k];
    const x = typeof v === "number" && Number.isFinite(v) ? v : HOOK_HOLD.mu[k];
    return (x - HOOK_HOLD.mu[k]) / HOOK_HOLD.sd[k];
  };
  const raw =
    z("hook_attention") + z("att_volatility") - 0.6 * z("hook_decay") - 0.5 * z("ending_lift");
  return Math.round(clamp(100 * normCdf(raw / HOOK_HOLD.rawSd), 0, 100));
}

/**
 * Brain-response readouts (0–100). `hookHold` is a reach-correlated attention
 * score (see above); `buyIntent` + `persuasion` are descriptive benchmark
 * percentiles (no view-prediction claim — the view outlook tier is the only
 * performance claim).
 */
export function brainScores(features: SapientFeatures): BrainScores {
  const purchase = pct(features, "purchase_intent");
  const manipulation = pct(features, "manipulation");

  return {
    hookHold: hookHoldScore(features),
    buyIntent: Math.round(purchase),
    persuasion: Math.round(manipulation),
  };
}
