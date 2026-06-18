"use client";

/**
 * ScanResults — the premium dark results dashboard for an AI Video Feedback
 * scan. Renders straight from the persisted Sapient payload (manipulation /
 * sovereignty object + per-second timeline with the 7 brain networks +
 * buy-moments + attention moments). Everything here is descriptive readout
 * except the Performance Outlook tier (the one calibrated prediction).
 *
 * Theme: self-contained dark studio (deep near-black, glass cards, mono-tracked
 * labels). Lives inside VideoFeedback's full-bleed dark Shell.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  TrendingUp,
  TrendingDown,
  Minus,
  Lightbulb,
  ChevronDown,
  Zap,
  ArrowUpRight,
  ArrowDownRight,
} from "lucide-react";
import dynamic from "next/dynamic";

// r3f can't SSR — load the 3D brain client-only, with the SVG map as fallback.
const Brain3D = dynamic(() => import("./Brain3D"), {
  ssr: false,
  loading: () => <div className="h-[280px] w-full animate-pulse rounded-2xl bg-[var(--surface)]" />,
});

// ─── Data shapes (loose — the API omits fields per scan) ────────────────────

interface Circuit {
  key?: string;
  label?: string;
  plain?: string;
  value?: number;
  direction?: "up" | "down" | string;
  reading?: string;
  meaning?: string;
}
interface Manipulation {
  conversion_risk?: number;
  risk_band?: string;
  sovereignty?: number;
  quadrant?: { label?: string; how?: string; lowers_guard?: number; wins_over?: number };
  circuits?: Circuit[];
  mechanisms?: { key?: string; label?: string; share?: number }[];
  tactics?: { tactic?: string; kind?: string; at_sec?: number; quote?: string }[];
  threat?: { label?: string; severity?: string; color?: string; note?: string };
  timeline?: { sec?: number; exposure?: number; reward?: number; effort?: number; alarm?: number }[];
}
interface TimelinePoint {
  second?: number;
  scores?: Record<string, number | null | undefined>;
  raw?: Record<string, number | null | undefined>; // 7 brain networks (z-scores)
  raw_labeled?: Record<string, number | null | undefined>;
}
interface Moment {
  type?: string;
  second?: number;
  to?: number;
  reason?: string;
}
export interface ScanResultsData {
  title: string | null;
  videoUrl: string | null;
  overallScore: number | null;
  grade: string | null;
  durationSec: number | null;
  summary: string | null;
  viewOutlookTier: "under" | "around" | "above" | null;
  viewOutlookLeaning: "below" | "above" | null;
  engagementScore: number | null;
  buyIntentScore: number | null;
  persuasionScore: number | null;
  insights: { id: string; kind: string; title: string; detail: string; atSecond: number | null }[] | null;
  timeline: TimelinePoint[] | null;
  moments: Moment[] | null;
  manipulation: Manipulation | null;
}

// ─── helpers ────────────────────────────────────────────────────────────────

const clamp = (n: number, lo = 0, hi = 100): number => Math.max(lo, Math.min(hi, n));
/** Map a z-score (~ -2..+3) to a 0–100 display value. */
const z01 = (z: number): number => clamp(((z + 1.2) / 3.2) * 100);
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const avg = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const mmss = (s: number): string => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;

/**
 * A 0–100 benchmark PERCENTILE → a descriptive band. These readouts are NOT
 * pass/fail grades and NOT view predictions — they describe how the audience
 * brain responds vs Sapient's corpus (see scores.ts honesty contract). So the
 * band reads as "where it sits vs the benchmark", never "needs work" — a video
 * that's below the benchmark here can still go viral on a strong hook.
 */
function scoreBand(v: number | null): { word: string; color: string } {
  if (v == null) return { word: "—", color: "#9ca3af" };
  if (v >= 66) return { word: "top third", color: "#34d399" };
  if (v >= 34) return { word: "mid-pack", color: "#fbbf24" };
  return { word: "below benchmark", color: "#94a3b8" };
}

/** Plain-language meaning per headline metric — descriptive (vs the benchmark),
 *  never a verdict on whether the video "worked". */
const METRIC_COPY: Record<string, { strong: string; weak: string }> = {
  Attention: {
    strong: "Holds sustained attention above our benchmark.",
    weak: "Sustained attention reads below our benchmark — but a sharp hook can still drive huge reach (and may already have). Tighten the first 3s + the dips flagged below to lift watch-through.",
  },
  "Buy intent": {
    strong: "Strong purchase signal vs our benchmark.",
    weak: "Purchase signal is mild vs our benchmark — make the benefit/offer land harder and sooner.",
  },
  Persuasion: {
    strong: "Strong persuasive pull — exactly what converts.",
    weak: "Gentle pull vs our benchmark — add proof, a sharper reason-why, and a clear CTA.",
  },
  Overall: {
    strong: "Strong overall brain response vs our benchmark.",
    weak: "Mixed brain response — start with the top fix below.",
  },
};

const OUTLOOK = {
  above: { label: "Above your usual range", Icon: TrendingUp, color: "#34d399" },
  around: { label: "Around your usual range", Icon: Minus, color: "#fbbf24" },
  under: { label: "Below your usual range", Icon: TrendingDown, color: "#fb7185" },
} as const;

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-5 ${className}`}>
      {children}
    </div>
  );
}
function Label({ children }: { children: React.ReactNode }) {
  return <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--glass-text-dim)]">{children}</p>;
}
function Why({ text }: { text?: string | null }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  return (
    <div className="mt-3">
      <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--glass-text-dim)] hover:text-[var(--glass-text-muted)]">
        <ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} /> Why this score
      </button>
      {open && <p className="mt-2 text-xs leading-relaxed text-[var(--glass-text-muted)]">{text}</p>}
    </div>
  );
}
/** Horizontal bar with a label + value. tone picks the fill color. */
function Bar({ label, value, tone = "good" }: { label: string; value: number; tone?: "good" | "risk" }) {
  const color = tone === "risk" ? "#fb7185" : "#34d399";
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-xs">
        <span className="text-[var(--glass-text-muted)]">{label}</span>
        <span className="tabular-nums text-[var(--glass-text-dim)]">{Math.round(value)}</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-secondary)]">
        <motion.div className="h-full rounded-full" style={{ background: color }} initial={{ width: 0 }} animate={{ width: `${clamp(value)}%` }} transition={{ duration: 0.7, ease: "easeOut" }} />
      </div>
    </div>
  );
}

// ─── main ─────────────────────────────────────────────────────────────────

export function ScanResults({ scan, onReset }: { scan: ScanResultsData; onReset: () => void }) {
  const tier = scan.viewOutlookTier ? OUTLOOK[scan.viewOutlookTier] : null;
  const m = scan.manipulation;
  const tl = scan.timeline ?? [];
  const n = tl.length;

  // Per-network averages (z-scores) for the 3D brain heatmap.
  const NETWORKS = ["Limbic", "Visual", "Somatomotor", "Default Mode", "Frontoparietal", "Dorsal Attention", "Ventral Attention"];
  const netAvg: Record<string, number> = Object.fromEntries(
    NETWORKS.map((nk) => [nk, avg(tl.map((p) => num(p.raw?.[nk]) ?? 0))]),
  );

  // ── Scrubbable playhead — the video + timeline + all graphs share one
  //    "current second". null = overview (show whole-video averages). ────────
  const [cur, setCur] = useState<number | null>(null);
  const [videoOk, setVideoOk] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  // Reset the playhead when a different scan is opened (same component reused).
  useEffect(() => { setCur(null); setVideoOk(true); }, [scan.videoUrl]);

  const lastSec = n > 0 ? n - 1 : 0;
  const clampSec = (s: number): number => Math.max(0, Math.min(lastSec, Math.round(s)));
  // Move the playhead AND the video to a given second (drag a graph → seek).
  const seek = useCallback(
    (s: number) => {
      const sec = Math.max(0, Math.min(lastSec, Math.round(s)));
      setCur(sec);
      const v = videoRef.current;
      if (v && Number.isFinite(v.duration)) v.currentTime = sec;
    },
    [lastSec],
  );

  // Brain reflects the current second while scrubbing; the whole-video average
  // at rest. Per-second network z-scores live on timeline[i].raw.
  const ci = cur ?? 0;
  const brainAct =
    cur != null && tl[cur]?.raw
      ? Object.fromEntries(NETWORKS.map((nk) => [nk, num(tl[cur]?.raw?.[nk]) ?? 0]))
      : netAvg;

  // Conversion-risk sub-bars from the manipulation per-second timeline (z → 0-100).
  const mt = m?.timeline ?? [];
  const wanting = z01(avg(mt.map((p) => num(p.reward) ?? 0)));
  const effort = z01(avg(mt.map((p) => num(p.effort) ?? 0)));
  const hesitation = z01(avg(mt.map((p) => num(p.alarm) ?? 0)));

  // Breakdown bars from raw_labeled (z) + lens scores (already 0-100).
  const rl = (k: string): number => z01(avg(tl.map((p) => num(p.raw_labeled?.[k]) ?? 0)));
  const ls = (k: string): number => avg(tl.map((p) => num(p.scores?.[k]) ?? 0));
  // All-positive strengths (higher = better). Friction (effort/hesitation) is
  // shown constructively in the Conversion-readiness card instead.
  const breakdown: { label: string; value: number; tone: "good" | "risk" }[] = [
    { label: "Visual Pull", value: rl("Visual"), tone: "good" },
    { label: "Voice Impact", value: rl("Voice"), tone: "good" },
    { label: "Cognitive Grip", value: rl("Cognitive"), tone: "good" },
    { label: "Emotional Hit", value: rl("Emotional"), tone: "good" },
    { label: "Memorability", value: rl("Memory"), tone: "good" },
    { label: "Buy Signal", value: ls("purchase_intent"), tone: "good" },
  ];

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h2 className="truncate text-sm font-semibold text-[var(--foreground)]">{scan.title ?? "Your video"}</h2>
        <button onClick={onReset} className="shrink-0 rounded-lg border border-[var(--input-border)] bg-[var(--surface-secondary)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:border-[var(--color-primary)]">Scan another</button>
      </div>

      {/* Performance outlook — the one prediction */}
      {tier && (
        <div className="rounded-2xl border p-5" style={{ borderColor: `${tier.color}44`, background: `${tier.color}0f` }}>
          <Label>Performance outlook</Label>
          <div className="mt-2 flex items-center gap-2.5">
            <tier.Icon className="h-6 w-6" style={{ color: tier.color }} />
            <span className="text-2xl font-semibold" style={{ color: tier.color }}>
              {tier.label}{scan.viewOutlookLeaning ? `, leaning ${scan.viewOutlookLeaning}` : ""}
            </span>
          </div>
          <p className="mt-2 text-xs text-[var(--glass-text-dim)]">Calibrated 3-tier outlook (90% within one tier). We don&apos;t predict exact view counts — that wasn&apos;t accurate enough to be honest.</p>
        </div>
      )}

      {/* Video + scrubbable timeline — drives every graph below */}
      {scan.videoUrl && videoOk && (
        <Card className="!p-4">
          <div className="grid gap-4 sm:grid-cols-[auto,1fr] sm:items-start">
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <video
              ref={videoRef}
              src={scan.videoUrl}
              controls
              playsInline
              preload="metadata"
              onError={() => setVideoOk(false)}
              onTimeUpdate={(e) => setCur(clampSec(e.currentTarget.currentTime))}
              className="mx-auto max-h-[360px] w-auto rounded-xl bg-black"
            />
            <div className="min-w-0">
              <div className="flex items-center justify-between">
                <Label>Scrub the timeline</Label>
                <span className="text-xs tabular-nums text-[var(--glass-text-dim)]">
                  {mmss(ci)}{n > 0 ? ` / ${mmss(lastSec)}` : ""}
                </span>
              </div>
              <p className="mt-1 text-[11px] leading-snug text-[var(--glass-text-dim)]">
                Play or drag — the brain map and the graphs below follow the exact moment you&apos;re on.
              </p>
              {n > 1 && (
                <input
                  type="range"
                  min={0}
                  max={lastSec}
                  step={1}
                  value={ci}
                  onChange={(e) => seek(Number(e.target.value))}
                  aria-label="Scrub video timeline"
                  className="mt-3 w-full accent-emerald-400"
                />
              )}
              {n > 0 && (
                <div className="mt-4 grid grid-cols-2 gap-2.5">
                  <Bar label="Attention" value={clamp(num(tl[ci]?.scores?.attention) ?? 0)} tone="good" />
                  <Bar label="Reward pull" value={z01(num(mt[ci]?.reward) ?? 0)} tone="good" />
                  <Bar label="Hesitation" value={z01(num(mt[ci]?.alarm) ?? 0)} tone="risk" />
                  <Bar label="Mental effort" value={z01(num(mt[ci]?.effort) ?? 0)} tone="risk" />
                </div>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* 3D brain (un-boxed — floats on the page) + headline readouts */}
      <div className="grid items-center gap-4 lg:grid-cols-2">
        <div>
          <Label>Brain-response map</Label>
          <Brain3D activations={brainAct} height={300} />
        </div>
        <div className="grid grid-cols-2 content-start gap-3">
          <Readout label="Attention" value={scan.engagementScore} />
          <Readout label="Buy intent" value={scan.buyIntentScore} />
          <Readout label="Persuasion" value={scan.persuasionScore} />
          <Readout label="Overall" value={scan.overallScore} suffix={scan.grade ? ` · ${scan.grade}` : ""} />
        </div>
      </div>

      {/* Honesty: these readouts describe brain response vs a benchmark — they
          do NOT predict reach (which is hook/share-driven). Keeps a low
          "Attention" on a video that went viral from reading as "this failed". */}
      <p className="-mt-1 text-[11px] leading-snug text-[var(--glass-text-dim)]">
        These four describe how the audience brain responds <span className="font-medium text-[var(--glass-text-muted)]">vs Sapient&apos;s benchmark</span> — not whether it&apos;ll go viral. Reach is hook- and share-driven, so a video can blow up while sustained attention reads lower here. The <span className="font-medium text-[var(--glass-text-muted)]">Performance outlook</span> above is the one reach signal.
      </p>

      {/* Insights */}
      {scan.insights && scan.insights.length > 0 && (
        <div>
          <div className="mb-3 flex items-center gap-2"><Lightbulb className="h-4 w-4 text-amber-300" /><h3 className="text-sm font-semibold text-[var(--foreground)]">What to change</h3></div>
          <div className="space-y-2.5">
            {scan.insights.map((ins) => (
              <Card key={ins.id}>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-[var(--foreground)]">{ins.title}</span>
                  {ins.atSecond != null && <span className="rounded-full bg-[var(--surface-secondary)] px-2 py-0.5 text-[10px] tabular-nums text-[var(--glass-text-muted)]">{mmss(ins.atSecond)}</span>}
                  {ins.kind === "predictive" && <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-600">drives reach</span>}
                </div>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--glass-text-muted)]">{ins.detail}</p>
              </Card>
            ))}
          </div>
        </div>
      )}

      {/* Manipulation & Sovereignty + Conversion-risk */}
      {m && (
        <div className="grid gap-4 lg:grid-cols-2">
          {/* Persuasion power — the SAME data Sapient frames as "manipulation",
              but for a UGC creator a video that captures attention + drives
              reward IS the goal, so it reads as a positive strength. */}
          <Card>
            <div className="flex items-center justify-between">
              <Label>Persuasion power</Label>
              {(() => {
                const strength = clamp(100 - (num(m.sovereignty) ?? 50));
                const badge = strength >= 67 ? "Highly persuasive" : strength >= 40 ? "Persuasive" : "Gentle pull";
                const col = strength >= 67 ? "#34d399" : strength >= 40 ? "#fbbf24" : "#9ca3af";
                return (
                  <span className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ color: col, background: `${col}1f` }}>
                    <Zap className="h-3 w-3" /> {badge}
                  </span>
                );
              })()}
            </div>
            {typeof m.sovereignty === "number" && (
              <p className="mt-2 text-xs text-[var(--glass-text-muted)]">
                Persuasion strength <span className="font-semibold text-[var(--foreground)]">{Math.round(clamp(100 - m.sovereignty))}</span>/100 — how strongly the video pulls a viewer toward acting.
              </p>
            )}
            <div className="mt-3 space-y-2.5">
              {(m.circuits ?? []).map((c, i) => {
                const v = num(c.value) ?? 0;
                const up = c.direction === "up";
                const key = (c.key ?? "").toLowerCase();
                // Persuasion-positive: reward/personal-relevance UP, or
                // skepticism/alarm DOWN. That's the content doing its job.
                const positive = (key === "reward" || key === "selfref") ? up : !up;
                const note = key === "reward" ? "reward is firing"
                  : key === "selfref" ? "feels personal"
                  : key === "evaluation" ? "skepticism lowered"
                  : key === "alarm" ? "no resistance"
                  : (c.reading ?? "");
                const col = positive ? "#34d399" : "#fbbf24";
                return (
                  <div key={i}>
                    <div className="mb-1 flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1 text-[var(--glass-text-muted)]">
                        {positive ? <ArrowUpRight className="h-3 w-3" style={{ color: col }} /> : <ArrowDownRight className="h-3 w-3" style={{ color: col }} />}
                        {c.label}
                      </span>
                      <span style={{ color: col }}>{note}</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-secondary)]">
                      <motion.div className="h-full rounded-full" style={{ background: col }} initial={{ width: 0 }} animate={{ width: `${z01(Math.abs(v) + 0.3)}%` }} transition={{ duration: 0.6 }} />
                    </div>
                  </div>
                );
              })}
            </div>
            <Why text={m.quadrant?.how} />
          </Card>

          {/* Conversion readiness — flip "conversion-risk" (friction) into the
              positive: high reward + low effort + low hesitation = ready to act. */}
          <Card>
            <Label>Conversion readiness</Label>
            {(() => {
              const readiness = clamp(100 - (num(m.conversion_risk) ?? 50));
              const col = readiness >= 60 ? "#34d399" : readiness >= 40 ? "#fbbf24" : "#fb7185";
              const word = readiness >= 60 ? "ready to convert" : readiness >= 40 ? "some friction to trim" : "friction is costing you";
              return (
                <div className="mt-1 flex items-end gap-2">
                  <span className="text-3xl font-bold" style={{ color: col }}>{Math.round(readiness)}</span>
                  <span className="pb-1 text-xs text-[var(--glass-text-dim)]">/ 100 · {word}</span>
                </div>
              );
            })()}
            <div className="mt-4 space-y-2.5">
              <Bar label="Reward pull" value={wanting} tone="good" />
              <Bar label="Effortless to follow" value={clamp(100 - effort)} tone="good" />
              <Bar label="Viewer confidence" value={clamp(100 - hesitation)} tone="good" />
            </div>
            {(m.tactics ?? []).slice(0, 3).length > 0 && (
              <div className="mt-4">
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--glass-text-dim)]">Persuasion levers you used</p>
                {(m.tactics ?? []).slice(0, 3).map((t, i) => (
                  <p key={i} className="text-[11px] text-[var(--glass-text-muted)]">
                    <span className="text-emerald-600">{t.tactic}</span>{t.at_sec != null ? ` · ${mmss(t.at_sec)}` : ""}
                  </p>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Breakdown bars */}
      {tl.length > 0 && (
        <Card>
          <Label>Breakdown</Label>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            {breakdown.map((b) => <Bar key={b.label} label={b.label} value={b.value} tone={b.tone} />)}
          </div>
        </Card>
      )}

      {/* Activation per-second heatmap */}
      {tl.length > 1 && <ActivationGrid tl={tl} mt={mt} cur={cur} onScrub={seek} />}

      {/* Predicted attention */}
      {tl.length > 1 && <AttentionLine tl={tl} moments={scan.moments ?? []} cur={cur} onScrub={seek} />}

      {scan.summary && (
        <Card><p className="text-sm leading-relaxed text-[var(--glass-text-muted)]">{scan.summary}</p></Card>
      )}
    </div>
  );
}

function Readout({ label, value, suffix = "" }: { label: string; value: number | null; suffix?: string }) {
  const band = scoreBand(value);
  const copy = METRIC_COPY[label];
  // Percentile median is 50 — above it reads positive, below it gets the
  // descriptive/contextual line (which reconciles a low score with virality).
  const meaning = copy ? (value != null && value >= 50 ? copy.strong : copy.weak) : null;
  return (
    <Card className="!p-4">
      <div className="flex items-baseline justify-between">
        <Label>{label}</Label>
        {value != null && (
          <span className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: band.color }}>{band.word}</span>
        )}
      </div>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-[var(--foreground)]">
        {value ?? "—"}<span className="text-sm font-normal text-[var(--glass-text-dim)]"> / 100</span>
        <span className="text-xs font-normal text-[var(--glass-text-dim)]">{suffix}</span>
      </p>
      {meaning && <p className="mt-1.5 text-[11px] leading-snug text-[var(--glass-text-dim)]">{meaning}</p>}
    </Card>
  );
}

// Per-second activation heatmap: rows = signals, cols = seconds.
function ActivationGrid({
  tl,
  mt,
  cur,
  onScrub,
}: {
  tl: TimelinePoint[];
  mt: Manipulation["timeline"];
  cur: number | null;
  onScrub?: (sec: number) => void;
}) {
  const rows: { label: string; tone: "good" | "risk"; get: (i: number) => number }[] = [
    { label: "Visual Pull", tone: "good", get: (i) => z01(num(tl[i]?.raw_labeled?.Visual) ?? 0) },
    { label: "Voice Impact", tone: "good", get: (i) => z01(num(tl[i]?.raw_labeled?.Voice) ?? 0) },
    { label: "Cognitive Grip", tone: "good", get: (i) => z01(num(tl[i]?.raw_labeled?.Cognitive) ?? 0) },
    { label: "Emotional Hit", tone: "good", get: (i) => z01(num(tl[i]?.raw_labeled?.Emotional) ?? 0) },
    { label: "Memorability", tone: "good", get: (i) => z01(num(tl[i]?.raw_labeled?.Memory) ?? 0) },
    { label: "Buy Signal", tone: "good", get: (i) => num(tl[i]?.scores?.purchase_intent) ?? 0 },
    { label: "Hesitation / Risk", tone: "risk", get: (i) => z01(num(mt?.[i]?.alarm) ?? 0) },
    { label: "Mental Effort", tone: "risk", get: (i) => z01(num(mt?.[i]?.effort) ?? 0) },
  ];
  const n = tl.length;
  const cell = (v: number, tone: "good" | "risk"): string => {
    const a = clamp(v) / 100;
    return tone === "risk"
      ? `rgba(244,63,94,${0.12 + a * 0.8})`
      : `rgba(52,211,153,${0.1 + a * 0.85})`;
  };
  const ci = cur != null ? Math.max(0, Math.min(n - 1, cur)) : null;
  const frac = ci != null && n > 1 ? ci / (n - 1) : 0;
  // Map a pointer x within the cells track (left of which is the 7.5rem label
  // gutter) to a second, and seek there.
  const seekFromPointer = (e: React.PointerEvent<HTMLDivElement>): void => {
    const r = e.currentTarget.getBoundingClientRect();
    onScrub?.(Math.round(((e.clientX - r.left) / r.width) * (n - 1)));
  };
  return (
    <Card>
      <Label>Activation · per second</Label>
      <div className="mt-3 overflow-x-auto">
        <div className="relative space-y-1">
          {rows.map((r) => (
            <div key={r.label} className="flex items-center gap-2">
              <span className="w-28 shrink-0 text-[10px] text-[var(--glass-text-dim)]">{r.label}</span>
              <div className="flex flex-1 gap-px">
                {Array.from({ length: n }).map((_, i) => (
                  <div key={i} className="h-3.5 flex-1" style={{ background: cell(r.get(i), r.tone), borderRadius: 1, minWidth: 2, opacity: ci != null && i !== ci ? 0.55 : 1 }} />
                ))}
              </div>
            </div>
          ))}
          {/* Click/drag the cells to scrub (sits over the track, left of the label gutter is excluded). */}
          {onScrub && n > 1 && (
            <div
              className="absolute inset-y-0 cursor-pointer"
              style={{ left: "7.5rem", right: 0 }}
              onPointerDown={seekFromPointer}
              onPointerMove={(e) => { if (e.buttons === 1) seekFromPointer(e); }}
            />
          )}
          {/* Playhead */}
          {ci != null && n > 1 && (
            <div className="pointer-events-none absolute inset-y-0" style={{ left: `calc(7.5rem + (100% - 7.5rem) * ${frac})` }}>
              <div className="h-full w-px bg-[var(--foreground)]/80" style={{ boxShadow: "0 0 6px rgba(99,102,241,0.7)" }} />
            </div>
          )}
        </div>
      </div>
      <div className="mt-2 flex items-center gap-3 text-[10px] text-[var(--glass-text-dim)]">
        <span>0:00</span><span className="flex-1" />{ci != null && <span className="tabular-nums text-[var(--foreground)]">{mmss(ci)}</span>}<span>{mmss(n - 1)}</span><span>each cell = 1s</span>
      </div>
    </Card>
  );
}

// Predicted attention line with slip markers + a scrubbable playhead.
function AttentionLine({
  tl,
  moments,
  cur,
  onScrub,
}: {
  tl: TimelinePoint[];
  moments: Moment[];
  cur: number | null;
  onScrub?: (sec: number) => void;
}) {
  const pts = tl.map((p, i) => ({ x: i, y: clamp(num(p.scores?.attention) ?? 0) }));
  const W = 600, H = 120, pad = 6;
  const n = pts.length;
  const sx = (x: number): number => pad + (x / Math.max(1, n - 1)) * (W - pad * 2);
  const sy = (y: number): number => H - pad - (y / 100) * (H - pad * 2);
  const path = pts.map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.x).toFixed(1)} ${sy(p.y).toFixed(1)}`).join(" ");
  const hold = Math.round(avg(pts.map((p) => p.y)));
  const slips = moments.filter((mo) => mo.type === "attention_drop" && typeof mo.second === "number");
  const ci = cur != null ? Math.max(0, Math.min(n - 1, cur)) : null;
  const curY = ci != null ? pts[ci]?.y ?? 0 : null;
  // Map a pointer x over the SVG to a second (the svg fills its box edge-to-edge).
  const seekFromPointer = (e: React.PointerEvent<SVGSVGElement>): void => {
    const r = e.currentTarget.getBoundingClientRect();
    onScrub?.(Math.round(((e.clientX - r.left) / r.width) * (n - 1)));
  };
  return (
    <Card>
      <div className="flex items-end justify-between">
        <Label>Predicted attention</Label>
        {ci != null ? (
          <span className="text-2xl font-bold tabular-nums text-[var(--foreground)]">{Math.round(curY ?? 0)}<span className="ml-1 text-[10px] font-normal text-[var(--glass-text-dim)]">at {mmss(ci)}</span></span>
        ) : (
          <span className="text-2xl font-bold tabular-nums text-[var(--foreground)]">{hold}<span className="ml-1 text-[10px] font-normal text-[var(--glass-text-dim)]">attention hold</span></span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className={`mt-3 h-28 w-full ${onScrub ? "cursor-pointer" : ""}`}
        preserveAspectRatio="none"
        onPointerDown={onScrub ? seekFromPointer : undefined}
        onPointerMove={onScrub ? (e) => { if (e.buttons === 1) seekFromPointer(e); } : undefined}
      >
        <line x1={pad} y1={sy(hold)} x2={W - pad} y2={sy(hold)} stroke="rgba(0,0,0,0.12)" strokeDasharray="3 4" />
        <path d={path} fill="none" stroke="#34d399" strokeWidth={2} strokeLinejoin="round" />
        {slips.map((mo, i) => (
          <line key={i} x1={sx(mo.second as number)} y1={pad} x2={sx(mo.second as number)} y2={H - pad} stroke="rgba(251,113,133,0.5)" strokeWidth={1} />
        ))}
        {ci != null && (
          <>
            <line x1={sx(ci)} y1={pad} x2={sx(ci)} y2={H - pad} stroke="#6366f1" strokeWidth={1.5} />
            <circle cx={sx(ci)} cy={sy(curY ?? 0)} r={3.5} fill="#6366f1" stroke="#fff" strokeWidth={1.5} />
          </>
        )}
      </svg>
      {slips.length > 0 && (
        <p className="mt-1 text-[11px] text-[var(--glass-text-dim)]">Attention likely slips at {slips.map((mo) => mmss(mo.second as number)).join(", ")}.</p>
      )}
    </Card>
  );
}
