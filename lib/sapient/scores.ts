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
  /** Predicted log2(performance multiple) — internal; never shown precisely. */
  logMultiple: number;
  /** Typical actual multiple for this tier (for honest phrasing). */
  typicalMultiple: number;
  calibrationVersion: string;
}

const clamp = (x: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, x));

/**
 * Predict the coarse 3-tier view outlook from the extracted features using the
 * fitted ridge model: standardize each kept feature, dot with weights, add the
 * intercept → log2(multiple), then bucket into the 3 tiers.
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

  return {
    tier,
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
  /** Attention percentile, blended toward emotional pull. */
  engagement: number;
  /** Purchase-intent percentile. */
  buyIntent: number;
  /** Purchase intent discounted when manipulation runs hot (coercive feel). */
  conversion: number;
  /**
   * A "virality feel" readout (0–100) derived from the SAME standardized model
   * signal as the outlook, squashed to a percentile-like score. The headline
   * performance claim is the OUTLOOK tier; this is its continuous companion for
   * the score card, not an independent prediction.
   */
  viralityFeel: number;
}

function pct(features: SapientFeatures, lens: string): number {
  const v = features[`pct_${lens}`];
  return typeof v === "number" && Number.isFinite(v) ? clamp(v, 0, 100) : 50;
}

export function brainScores(
  features: SapientFeatures,
  outlook: ViewOutlook,
): BrainScores {
  const attention = pct(features, "attention");
  const emotion = pct(features, "emotion");
  const purchase = pct(features, "purchase_intent");
  const manipulation = pct(features, "manipulation");

  // Engagement: attention-led, lifted by emotional pull (70/30).
  const engagement = clamp(0.7 * attention + 0.3 * emotion, 0, 100);

  // Conversion: buy-intent, discounted as manipulation climbs above neutral
  // (coercive-feeling content erodes trust → conversion). At manipulation=100
  // the discount is ~30%.
  const manipPenalty = clamp((manipulation - 50) / 50, 0, 1) * 0.3;
  const conversion = clamp(purchase * (1 - manipPenalty), 0, 100);

  // Virality feel: squash the model's log2-multiple through a logistic so 0×
  // (logMult 0) ≈ 50 and ±2 log units span most of the range. Companion to the
  // tier, NOT an extra prediction.
  const viralityFeel = clamp(100 / (1 + Math.exp(-outlook.logMultiple)), 0, 100);

  return {
    engagement: Math.round(engagement),
    buyIntent: Math.round(purchase),
    conversion: Math.round(conversion),
    viralityFeel: Math.round(viralityFeel),
  };
}
