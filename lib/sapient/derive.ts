/**
 * Turn a raw Sapient API scan into the derived record we persist on
 * SapientScan + render. The single seam between the API payload and our
 * calibrated scoring/insights, used by the webhook + worker poll-sweep.
 */
import { extractFeatures, type TimelinePoint } from "./features";
import { predictViewOutlook, brainScores } from "./scores";
import { generateInsights, type Insight } from "./insights";
import { normalizeStatus, type SapientScan, type ScanStatus } from "./types";

export interface DerivedScan {
  status: ScanStatus;
  overallScore: number | null;
  grade: string | null;
  durationSec: number | null;
  summary: string | null;
  viewOutlookTier: string | null;
  viewOutlookLeaning: string | null;
  engagementScore: number | null;
  buyIntentScore: number | null;
  persuasionScore: number | null;
  insights: Insight[];
  calibrationVersion: string | null;
}

export function deriveScan(scan: SapientScan): DerivedScan {
  const base = {
    status: normalizeStatus(scan.status),
    overallScore: scan.overall_score ?? null,
    grade: scan.grade ?? null,
    durationSec: scan.duration_sec ?? null,
    summary: scan.summary ?? null,
  };

  // The zod timeline is structurally the features TimelinePoint (scores +
  // benchmark) — cast to bridge the nominal types.
  const timeline = (scan.timeline ?? []) as unknown as TimelinePoint[];
  const features = extractFeatures(timeline);

  if (!features) {
    return {
      ...base,
      viewOutlookTier: null,
      viewOutlookLeaning: null,
      engagementScore: null,
      buyIntentScore: null,
      persuasionScore: null,
      insights: [],
      calibrationVersion: null,
    };
  }

  const outlook = predictViewOutlook(features);
  const scores = brainScores(features);
  const insights = generateInsights(timeline, features);

  return {
    ...base,
    viewOutlookTier: outlook.tier,
    viewOutlookLeaning: outlook.leaning,
    // engagementScore column now holds the Hook & Hold score (reach-correlated
    // attention score; replaced the ~zero-signal lens-average engagement).
    engagementScore: scores.hookHold,
    buyIntentScore: scores.buyIntent,
    persuasionScore: scores.persuasion,
    insights,
    calibrationVersion: outlook.calibrationVersion,
  };
}
