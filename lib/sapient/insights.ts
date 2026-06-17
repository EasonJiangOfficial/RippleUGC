/**
 * Sapient scan → actionable, timestamped insights. Deterministic + pure
 * (no LLM): a rule layer over the per-second curves + extracted features.
 *
 * Rule set + thresholds are from the backtest (mu ± 1sd) and the Codex design
 * review. Each rule is tagged:
 *  - "predictive": its feature carried real view signal (|rho| ≥ ~0.15), so the
 *    recommendation is grounded in what actually moved performance.
 *  - "descriptive": near-zero view signal (|rho| < 0.10) — surfaced as helpful
 *    context, never framed as "this will get you more views".
 *
 * The UI leads with these insights; raw metrics are the supporting layer.
 */
import { LENSES, type SapientFeatures, type TimelinePoint } from "./features";

export type InsightKind = "predictive" | "descriptive";

export interface Insight {
  id: string;
  kind: InsightKind;
  /** Higher shows first. Predictive rules outrank descriptive ones. */
  priority: number;
  title: string;
  detail: string;
  /** Timestamp anchor (seconds); null for whole-video rules. */
  atSecond: number | null;
}

// ── thresholds (mu ± 1sd from analysis-report.json) ──────────────────────────
const T = {
  deadZoneFrac: 0.135,
  latePeak: 0.408,
  lowHook: 49.6,
  hookDecay: -0.784,
  manipulationHotPct: 43.6,
  emotionHotPct: 28.6,
  emotionHotRaw: 57.7,
  endingDrop: -5.3,
  cognitiveOverloadRaw: 70,
  memoryCliffRaw: 40,
  shortRuntime: 10.6,
} as const;

/** mm:ss for an insight detail string. */
export function formatTimestamp(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function attentionSeries(tl: readonly TimelinePoint[]): number[] {
  return tl.map((t) => {
    const v = t.scores?.attention;
    return typeof v === "number" && Number.isFinite(v) ? v : NaN;
  });
}

function lensSeries(
  tl: readonly TimelinePoint[],
  lens: (typeof LENSES)[number],
  source: "score" | "pct",
): number[] {
  return tl.map((t) => {
    const v =
      source === "score"
        ? t.scores?.[lens]
        : t.benchmark?.[lens]?.percentile;
    return typeof v === "number" && Number.isFinite(v) ? v : NaN;
  });
}

const mean = (xs: number[]) => {
  const f = xs.filter(Number.isFinite);
  return f.length ? f.reduce((a, b) => a + b, 0) / f.length : 0;
};

/** argmax ignoring NaN; returns -1 if all NaN. */
function argmaxFinite(xs: number[]): number {
  let best = -1;
  let bestV = -Infinity;
  xs.forEach((v, i) => {
    if (Number.isFinite(v) && v > bestV) {
      bestV = v;
      best = i;
    }
  });
  return best;
}

function argminFiniteInRange(xs: number[], lo: number, hi: number): number {
  let best = -1;
  let bestV = Infinity;
  for (let i = lo; i < Math.min(hi, xs.length); i++) {
    if (Number.isFinite(xs[i]) && xs[i] < bestV) {
      bestV = xs[i];
      best = i;
    }
  }
  return best;
}

/** Start + end (inclusive) of the longest contiguous run below `threshold`. */
function longestRunBelow(
  xs: number[],
  threshold: number,
): { start: number; end: number } | null {
  let best: { start: number; end: number } | null = null;
  let runStart = -1;
  for (let i = 0; i <= xs.length; i++) {
    const below = i < xs.length && Number.isFinite(xs[i]) && xs[i] < threshold;
    if (below && runStart < 0) runStart = i;
    if (!below && runStart >= 0) {
      const len = i - runStart;
      if (!best || len > best.end - best.start + 1) {
        best = { start: runStart, end: i - 1 };
      }
      runStart = -1;
    }
  }
  return best;
}

/**
 * Generate prioritized, timestamped insights for a scan. Returns at most
 * `limit` (default 5) — predictive first, then descriptive — so the UI leads
 * with the highest-leverage, evidence-backed actions.
 */
export function generateInsights(
  timeline: readonly TimelinePoint[] | null | undefined,
  features: SapientFeatures | null,
  limit = 5,
): Insight[] {
  const tl = timeline ?? [];
  if (tl.length === 0 || !features) return [];

  const att = attentionSeries(tl);
  const meanAtt = mean(att);
  const out: Insight[] = [];

  // ── predictive rules (ordered by backtest signal strength) ──────────────
  // dead zone — strongest bad signal (rho -0.285)
  if ((features.dead_zone_frac ?? 0) > T.deadZoneFrac) {
    const run = longestRunBelow(att, meanAtt - 5);
    out.push({
      id: "dead_zone",
      kind: "predictive",
      priority: 100,
      title: "Attention flatlines mid-video",
      detail: run
        ? `Attention goes quiet from ${formatTimestamp(run.start)}–${formatTimestamp(run.end)}. Add a visual change, payoff, or product proof before this lull — dead seconds are the strongest drag on reach.`
        : "There are stretches where attention drops well below the video's average. Add a beat — a cut, reveal, or proof point — to re-energize them.",
      atSecond: run ? run.start : null,
    });
  }

  // late peak (rho -0.238)
  if ((features.peak_placement ?? 0) > T.latePeak) {
    const peak = argmaxFinite(att);
    out.push({
      id: "late_peak",
      kind: "predictive",
      priority: 90,
      title: "Your best moment lands too late",
      detail: `Your strongest moment is at ${formatTimestamp(peak)} — late in the video. Move that payoff or most surprising visual earlier; early peaks consistently outperform.`,
      atSecond: peak >= 0 ? peak : null,
    });
  }

  // weak hook (rho +0.161 → low hook hurts)
  if ((features.hook_attention ?? 100) < T.lowHook) {
    const low = argminFiniteInRange(att, 0, 3);
    out.push({
      id: "low_hook",
      kind: "predictive",
      priority: 85,
      title: "The opening isn't earning enough focus",
      detail: `The first seconds aren't holding attention${low >= 0 ? ` (weakest at ${formatTimestamp(low)})` : ""}. Open with the outcome, a product-in-use shot, or your strongest claim — not the setup.`,
      atSecond: low >= 0 ? low : 0,
    });
  }

  // hook decay (rho -0.150)
  if ((features.hook_decay ?? 0) < T.hookDecay) {
    const low = argminFiniteInRange(att, 3, 8);
    out.push({
      id: "hook_decay",
      kind: "predictive",
      priority: 80,
      title: "Attention drops right after the hook",
      detail: `Attention falls off just after the open${low >= 0 ? ` (around ${formatTimestamp(low)})` : ""}. Cut the setup and keep the payoff visible through the first beat so you don't lose viewers immediately.`,
      atSecond: low >= 0 ? low : null,
    });
  }

  // manipulation is a POSITIVE signal (rho +0.205) — encourage, don't penalize
  if ((features.pct_manipulation ?? 0) > T.manipulationHotPct) {
    const mp = argmaxFinite(lensSeries(tl, "manipulation", "pct"));
    out.push({
      id: "manipulation_hot",
      kind: "predictive",
      priority: 70,
      title: "Your persuasion is landing",
      detail: `The persuasive moment${mp >= 0 ? ` around ${formatTimestamp(mp)}` : ""} is doing real work for reach. Keep the intensity — just pair it with concrete proof so it feels earned, not like empty pressure.`,
      atSecond: mp >= 0 ? mp : null,
    });
  }

  // excess emotion without payoff (rho -0.172)
  if (
    (features.pct_emotion ?? 0) > T.emotionHotPct ||
    (features.raw_emotion ?? 0) > T.emotionHotRaw
  ) {
    const em = argmaxFinite(lensSeries(tl, "emotion", "score"));
    out.push({
      id: "excess_emotion",
      kind: "predictive",
      priority: 60,
      title: "Leaning on emotion over substance",
      detail: `The clip${em >= 0 ? ` (peaking at ${formatTimestamp(em)})` : ""} may be running on emotion without enough concrete payoff. Add product evidence, a specific result, or a clear before/after.`,
      atSecond: em >= 0 ? em : null,
    });
  }

  // ── descriptive rules (context only — near-zero view signal) ─────────────
  // ending drop (sign conflict in the fit → descriptive pending refit)
  if ((features.ending_lift ?? 0) < T.endingDrop) {
    const low = argminFiniteInRange(att, Math.max(0, att.length - 3), att.length);
    out.push({
      id: "ending_drop",
      kind: "descriptive",
      priority: 40,
      title: "The close loses the room",
      detail: `Attention drops in the final seconds${low >= 0 ? ` (lowest at ${formatTimestamp(low)})` : ""}. Bring your CTA, result, or product shot before that drop so the ending still counts.`,
      atSecond: low >= 0 ? low : null,
    });
  }

  // cognitive overload (descriptive)
  const cog = lensSeries(tl, "cognitive_effort", "score");
  const cogPeak = argmaxFinite(cog);
  if (cogPeak >= 0 && cog[cogPeak] >= T.cognitiveOverloadRaw) {
    out.push({
      id: "cognitive_overload",
      kind: "descriptive",
      priority: 30,
      title: "A section may be hard to follow",
      detail: `Around ${formatTimestamp(cogPeak)} viewers are processing a lot at once. Simplify the voiceover, reduce competing on-screen text, or split the idea into two beats.`,
      atSecond: cogPeak,
    });
  }

  // memory cliff (descriptive)
  const mem = lensSeries(tl, "memory", "score");
  const memLow = argminFiniteInRange(mem, 0, mem.length);
  if (memLow >= 0 && mem[memLow] <= T.memoryCliffRaw) {
    out.push({
      id: "memory_cliff",
      kind: "descriptive",
      priority: 20,
      title: "A moment that won't stick",
      detail: `The part around ${formatTimestamp(memLow)} is unlikely to be remembered. Reinforce the product, claim, or key visual just before it.`,
      atSecond: memLow,
    });
  }

  // short-runtime context (whole video; do NOT prescribe padding)
  if ((features.duration ?? 99) < T.shortRuntime) {
    out.push({
      id: "short_runtime",
      kind: "descriptive",
      priority: 10,
      title: "Very short — make sure it has room",
      detail: "This is quite short. Don't pad for length, but test a version with enough room for proof, product context, and a clear payoff.",
      atSecond: null,
    });
  }

  return out.sort((a, b) => b.priority - a.priority).slice(0, limit);
}
