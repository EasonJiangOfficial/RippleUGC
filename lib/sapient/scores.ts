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
  /** Attention percentile, blended toward emotional pull (descriptive). */
  engagement: number;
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
 * Descriptive brain-response readouts (benchmark percentiles, 0–100). NONE are
 * performance predictions — lens averages carried ~no view signal in the
 * backtest (|rho| < 0.10). The ONLY performance claim is the view outlook tier.
 */
export function brainScores(features: SapientFeatures): BrainScores {
  const attention = pct(features, "attention");
  const emotion = pct(features, "emotion");
  const purchase = pct(features, "purchase_intent");
  const manipulation = pct(features, "manipulation");

  // Engagement: attention-led, lifted by emotional pull (70/30).
  const engagement = clamp(0.7 * attention + 0.3 * emotion, 0, 100);

  return {
    engagement: Math.round(engagement),
    buyIntent: Math.round(purchase),
    persuasion: Math.round(manipulation),
  };
}
