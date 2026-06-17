"use client";

/**
 * VideoFeedback — the creator "AI Video Feedback" page. Submit a video (pick a
 * post / paste a link / upload), it scans on Sapient's brain-response API, and
 * we lead with actionable, timestamped INSIGHTS, then the 3-tier performance
 * outlook, brain readouts, a neural map, and the per-second timeline.
 *
 * Uses the app theme tokens (light/dark per the user's preference) — NOT a dark
 * island — with an indigo accent for the AI identity. Mac-only per owner ask;
 * non-Mac sees a graceful gate. Honesty: the outlook tier is the ONLY
 * performance claim; the readouts are descriptive (see lib/sapient).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Brain,
  Sparkles,
  Link2,
  Upload,
  Clapperboard,
  Loader2,
  TrendingUp,
  TrendingDown,
  Minus,
  AlertTriangle,
  Lightbulb,
} from "lucide-react";
import { BrainViz } from "./BrainViz";
import { TimelineChart } from "./TimelineChart";
import type { Lens } from "@/lib/sapient/features";

type Tab = "posts" | "link" | "upload";
type Phase = "input" | "submitting" | "scanning" | "done" | "error";

interface Insight {
  id: string;
  kind: "predictive" | "descriptive";
  title: string;
  detail: string;
  atSecond: number | null;
}
interface ScanRow {
  id: string;
  status: "QUEUED" | "RUNNING" | "COMPLETE" | "FAILED";
  title: string | null;
  overallScore: number | null;
  grade: string | null;
  durationSec: number | null;
  summary: string | null;
  viewOutlookTier: "under" | "around" | "above" | null;
  viewOutlookLeaning: "below" | "above" | null;
  engagementScore: number | null;
  buyIntentScore: number | null;
  persuasionScore: number | null;
  insights: Insight[] | null;
  timeline: { second?: number; scores?: Partial<Record<Lens, number>> }[] | null;
  moments: { second?: number; lens?: string; reason?: string }[] | null;
  errorMessage: string | null;
}
interface MyVideo {
  id: string;
  /** One platform, or several when the same video was cross-posted. */
  platforms: string[];
  caption: string | null;
  thumbnailUrl: string | null;
  videoUrl: string | null;
  viewCount: number;
}

/** Short platform tag for the picker badge (IG / TT / YT / FB). */
function platformAbbrev(p: string): string {
  return p === "INSTAGRAM"
    ? "IG"
    : p === "TIKTOK"
      ? "TT"
      : p === "YOUTUBE"
        ? "YT"
        : p === "FACEBOOK"
          ? "FB"
          : p.slice(0, 2).toUpperCase();
}

const OUTLOOK = {
  above: { label: "Above your usual range", Icon: TrendingUp, color: "#10b981" },
  around: { label: "Around your usual range", Icon: Minus, color: "#d97706" },
  under: { label: "Below your usual range", Icon: TrendingDown, color: "#e11d48" },
} as const;

export function VideoFeedback() {
  const [isMac, setIsMac] = useState<boolean | null>(null);
  useEffect(() => {
    const ua = navigator.userAgent + " " + (navigator.platform ?? "");
    setIsMac(/Mac/i.test(ua) && !/iPhone|iPad|iPod/i.test(ua));
  }, []);

  if (isMac === null) {
    return (
      <Shell>
        <div className="flex justify-center py-24">
          <Loader2 className="h-6 w-6 animate-spin text-[var(--glass-text-dim)]" />
        </div>
      </Shell>
    );
  }
  if (!isMac) return <MacGate />;
  return (
    <Shell>
      <Feedback />
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  // Normal app-themed page (NOT a dark island) — just a centered column inside
  // AppLayout's existing padded content box.
  return <div className="mx-auto max-w-5xl">{children}</div>;
}

function MacGate() {
  return (
    <Shell>
      <div className="mx-auto max-w-md py-28 text-center">
        <Brain className="mx-auto h-10 w-10 text-indigo-500" />
        <h1 className="mt-5 text-2xl font-semibold text-[var(--foreground)]">
          AI Video Feedback is Mac-only for now
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-[var(--glass-text-muted)]">
          The brain-response studio is tuned for Mac during early access. Open it
          on a Mac to score your videos and get neural feedback.
        </p>
      </div>
    </Shell>
  );
}

function Feedback() {
  const [tab, setTab] = useState<Tab>("posts");
  const [phase, setPhase] = useState<Phase>("input");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ScanRow | null>(null);
  const [history, setHistory] = useState<ScanRow[]>([]);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // input state
  const [linkUrl, setLinkUrl] = useState("");
  const [myVideos, setMyVideos] = useState<MyVideo[] | null>(null);

  const loadHistory = useCallback(async () => {
    try {
      const r = await fetch("/api/sapient/scans");
      if (r.ok) setHistory(((await r.json()).scans ?? []) as ScanRow[]);
    } catch {/* non-fatal */}
  }, []);

  useEffect(() => { void loadHistory(); }, [loadHistory]);
  useEffect(() => {
    if (tab === "posts" && myVideos === null) {
      void fetch("/api/sapient/my-videos")
        .then((r) => (r.ok ? r.json() : { videos: [] }))
        .then((d) => setMyVideos(d.videos ?? []))
        .catch(() => setMyVideos([]));
    }
  }, [tab, myVideos]);
  useEffect(() => () => { if (pollRef.current) clearTimeout(pollRef.current); }, []);

  const poll = useCallback((id: string) => {
    const tick = async () => {
      try {
        const r = await fetch(`/api/sapient/scans/${id}`);
        if (!r.ok) throw new Error("Lost the scan");
        const scan = (await r.json()) as ScanRow;
        if (scan.status === "COMPLETE") {
          setResult(scan); setPhase("done"); void loadHistory(); return;
        }
        if (scan.status === "FAILED") {
          setError(scan.errorMessage ?? "The scan failed. Try a different/public video URL."); setPhase("error"); return;
        }
        pollRef.current = setTimeout(tick, 4000);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Lost the scan"); setPhase("error");
      }
    };
    pollRef.current = setTimeout(tick, 3000);
  }, [loadHistory]);

  const submit = useCallback(async (body: { source: string; videoUrl: string; sourceId?: string; title?: string }) => {
    setPhase("submitting"); setError(null); setResult(null);
    try {
      const r = await fetch("/api/sapient/scans", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof d.error === "string" ? d.error : "Could not start the scan");
      setPhase("scanning"); poll(d.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start the scan"); setPhase("error");
    }
  }, [poll]);

  const onUpload = useCallback(async (file: File) => {
    setPhase("submitting"); setError(null);
    try {
      const presign = await fetch("/api/sapient/upload-url", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, contentType: file.type }),
      });
      const pd = await presign.json().catch(() => ({}));
      if (!presign.ok || !pd.uploadUrl || !pd.publicUrl) {
        throw new Error(typeof pd.error === "string" ? pd.error : "Upload setup failed");
      }
      const put = await fetch(pd.uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
      if (!put.ok) throw new Error("Upload failed");
      await submit({ source: "UPLOAD", videoUrl: pd.publicUrl, title: file.name });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed"); setPhase("error");
    }
  }, [submit]);

  const reset = () => { setPhase("input"); setResult(null); setError(null); };

  return (
    <div>
      <header className="mb-8 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/10 text-indigo-500">
          <Brain className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--foreground)]">AI Video Feedback</h1>
          <p className="text-xs text-[var(--glass-text-muted)]">Brain-response feedback on your videos, before you post.</p>
        </div>
      </header>

      <AnimatePresence mode="wait">
        {phase === "input" && (
          <motion.div key="input" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            {/* Hero — the rotating, color-shifting brain. The video library
                (InputPanel → "Your posts") sits directly below it. */}
            <div className="mb-6">
              <BrainViz size="hero" />
            </div>
            <InputPanel
              tab={tab} setTab={setTab}
              linkUrl={linkUrl} setLinkUrl={setLinkUrl}
              myVideos={myVideos}
              onSubmitLink={() => submit({ source: "URL", videoUrl: linkUrl.trim(), title: "Pasted link" })}
              onPickVideo={(v) => v.videoUrl && submit({ source: "PLATFORM_POST", videoUrl: v.videoUrl, sourceId: v.id, title: v.caption ?? v.platforms.join(" · ") })}
              onUpload={onUpload}
            />
            {history.length > 0 && <HistoryList history={history} onOpen={(s) => { setResult(s); setPhase("done"); }} />}
          </motion.div>
        )}

        {(phase === "submitting" || phase === "scanning") && (
          <motion.div key="loading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="py-24 text-center">
            <div className="relative mx-auto h-16 w-16">
              <motion.div className="absolute inset-0 rounded-full bg-indigo-500/20" animate={{ scale: [1, 1.4, 1], opacity: [0.6, 0, 0.6] }} transition={{ duration: 2, repeat: Infinity }} />
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-indigo-500/10"><Brain className="h-7 w-7 text-indigo-500" /></div>
            </div>
            <p className="mt-6 text-sm font-medium text-[var(--foreground)]">{phase === "submitting" ? "Sending your video to the brain-response engine…" : "Scanning — reading attention, emotion, intent second by second…"}</p>
            <p className="mt-1.5 text-xs text-[var(--glass-text-dim)]">This takes a couple of minutes. You can leave — it'll be in your history.</p>
          </motion.div>
        )}

        {phase === "error" && (
          <motion.div key="error" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="rounded-2xl border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/5 p-6">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 text-[var(--color-danger)]" />
              <div>
                <p className="text-sm font-medium text-[var(--color-danger)]">Couldn't finish the scan</p>
                <p className="mt-1 text-sm text-[var(--glass-text-muted)]">{error}</p>
                <button onClick={reset} className="mt-4 rounded-lg border border-[var(--input-border)] bg-[var(--surface-secondary)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:border-[var(--color-primary)]">Try another video</button>
              </div>
            </div>
          </motion.div>
        )}

        {phase === "done" && result && (
          <motion.div key="done" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
            <Results scan={result} onReset={reset} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function InputPanel(props: {
  tab: Tab; setTab: (t: Tab) => void;
  linkUrl: string; setLinkUrl: (s: string) => void;
  myVideos: MyVideo[] | null;
  onSubmitLink: () => void;
  onPickVideo: (v: MyVideo) => void;
  onUpload: (f: File) => void;
}) {
  const tabs: { id: Tab; label: string; Icon: typeof Link2 }[] = [
    { id: "posts", label: "Your posts", Icon: Clapperboard },
    { id: "link", label: "Paste a link", Icon: Link2 },
    { id: "upload", label: "Upload", Icon: Upload },
  ];
  return (
    <div className="rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-1.5">
      <div className="flex gap-1 rounded-xl bg-[var(--surface-secondary)] p-1">
        {tabs.map(({ id, label, Icon }) => (
          <button key={id} onClick={() => props.setTab(id)}
            className={`flex flex-1 items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium transition-colors ${props.tab === id ? "bg-indigo-500/10 text-indigo-600" : "text-[var(--glass-text-muted)] hover:text-[var(--foreground)]"}`}>
            <Icon className="h-4 w-4" />{label}
          </button>
        ))}
      </div>
      <div className="p-5">
        {props.tab === "link" && (
          <div className="space-y-3">
            <p className="text-sm text-[var(--glass-text-muted)]">Paste a public video link — a Google Drive share, or a direct TikTok / Instagram video URL.</p>
            <div className="flex gap-2">
              <input value={props.linkUrl} onChange={(e) => props.setLinkUrl(e.target.value)} placeholder="https://…"
                className="flex-1 rounded-xl border border-[var(--input-border)] bg-[var(--input-bg)] px-4 py-2.5 text-sm text-[var(--foreground)] outline-none focus:border-[var(--color-primary)]" />
              <button onClick={props.onSubmitLink} disabled={!/^https?:\/\//.test(props.linkUrl.trim())}
                className="rounded-xl bg-indigo-500 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-600 disabled:opacity-40">
                <Sparkles className="mr-1.5 inline h-4 w-4" />Scan
              </button>
            </div>
          </div>
        )}
        {props.tab === "upload" && (
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-[var(--input-border)] py-12 text-center transition hover:border-indigo-400">
            <Upload className="h-7 w-7 text-[var(--glass-text-dim)]" />
            <span className="mt-3 text-sm font-medium text-[var(--foreground)]">Drop a video or click to upload</span>
            <span className="mt-1 text-xs text-[var(--glass-text-dim)]">MP4 / MOV — we generate a private link and scan it.</span>
            <input type="file" accept="video/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) props.onUpload(f); }} />
          </label>
        )}
        {props.tab === "posts" && (
          <div>
            {props.myVideos === null ? (
              <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-[var(--glass-text-dim)]" /></div>
            ) : props.myVideos.length === 0 ? (
              <p className="py-10 text-center text-sm text-[var(--glass-text-muted)]">No connected-account videos yet. Use “Paste a link” or “Upload”.</p>
            ) : (
              <div className="grid max-h-[58vh] grid-cols-3 gap-2 overflow-y-auto pr-1 sm:grid-cols-4 lg:grid-cols-5">
                {props.myVideos.map((v) => (
                  <button key={v.id} onClick={() => props.onPickVideo(v)}
                    className="group relative overflow-hidden rounded-lg border border-[var(--input-border)] bg-[var(--surface-secondary)] text-left transition-colors hover:border-indigo-400">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {v.thumbnailUrl ? <img src={v.thumbnailUrl} alt="" className="aspect-[9/16] w-full object-cover" /> : <div className="aspect-[9/16] w-full bg-[var(--surface-secondary)]" />}
                    {/* Platform badge(s) — several when the same video was cross-posted.
                        Dark chip over the image works on any thumbnail. */}
                    <div className="absolute left-1 top-1 flex gap-0.5">
                      {v.platforms.map((p) => (
                        <span key={p} className="rounded bg-black/65 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-white backdrop-blur-sm">{platformAbbrev(p)}</span>
                      ))}
                    </div>
                    <div className="p-1.5">
                      <p className="truncate text-[10px] text-[var(--glass-text-muted)]">{v.caption ?? v.platforms.join(" · ")}</p>
                      <p className="text-[9px] text-[var(--glass-text-dim)]">{v.viewCount.toLocaleString()} views</p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Results({ scan, onReset }: { scan: ScanRow; onReset: () => void }) {
  const insights = scan.insights ?? [];
  const tier = scan.viewOutlookTier ? OUTLOOK[scan.viewOutlookTier] : null;
  const activations: Partial<Record<Lens, number>> = {
    attention: scan.engagementScore ?? undefined,
    purchase_intent: scan.buyIntentScore ?? undefined,
    manipulation: scan.persuasionScore ?? undefined,
  };
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-[var(--foreground)]">{scan.title ?? "Your video"}</h2>
        <button onClick={onReset} className="rounded-lg border border-[var(--input-border)] bg-[var(--surface-secondary)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:border-[var(--color-primary)]">Scan another</button>
      </div>

      {/* Outlook — the only performance claim */}
      {tier && (
        <div className="rounded-2xl border p-5" style={{ borderColor: `${tier.color}55`, background: `${tier.color}14` }}>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--glass-text-muted)]">Performance outlook</p>
          <div className="mt-2 flex items-center gap-2.5">
            <tier.Icon className="h-6 w-6" style={{ color: tier.color }} />
            <span className="text-2xl font-semibold" style={{ color: tier.color }}>
              {tier.label}{scan.viewOutlookLeaning ? `, leaning ${scan.viewOutlookLeaning}` : ""}
            </span>
          </div>
          <p className="mt-2 text-xs text-[var(--glass-text-muted)]">A calibrated 3-tier outlook (90% within one tier). We don't predict exact view counts — that wasn't accurate enough to be honest.</p>
        </div>
      )}

      {/* Insights first */}
      {insights.length > 0 && (
        <div>
          <div className="mb-3 flex items-center gap-2"><Lightbulb className="h-4 w-4 text-amber-500" /><h3 className="text-sm font-semibold text-[var(--foreground)]">What to change</h3></div>
          <div className="space-y-2.5">
            {insights.map((ins) => (
              <div key={ins.id} className="rounded-xl border border-[var(--input-border)] bg-[var(--surface)] p-4">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-[var(--foreground)]">{ins.title}</span>
                  {ins.atSecond != null && <span className="rounded-full bg-[var(--surface-secondary)] px-2 py-0.5 text-[10px] tabular-nums text-[var(--glass-text-muted)]">{Math.floor(ins.atSecond / 60)}:{String(Math.round(ins.atSecond) % 60).padStart(2, "0")}</span>}
                  {ins.kind === "predictive" && <span className="rounded-full bg-[var(--color-success)]/12 px-2 py-0.5 text-[10px] text-[var(--color-success)]">drives reach</span>}
                </div>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--glass-text-muted)]">{ins.detail}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Brain readouts */}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-5">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-[0.12em] text-[var(--glass-text-muted)]">Brain-response map</h3>
          <BrainViz activations={activations} />
        </div>
        <div className="grid grid-cols-3 gap-3 content-start">
          <Readout label="Engagement" value={scan.engagementScore} />
          <Readout label="Buy intent" value={scan.buyIntentScore} />
          <Readout label="Persuasion" value={scan.persuasionScore} />
          {scan.overallScore != null && <Readout label="Overall" value={scan.overallScore} suffix={scan.grade ? ` · ${scan.grade}` : ""} />}
        </div>
      </div>

      {scan.summary && <p className="rounded-xl border border-[var(--input-border)] bg-[var(--surface)] p-4 text-sm leading-relaxed text-[var(--glass-text-muted)]">{scan.summary}</p>}

      {/* Per-second timeline */}
      {scan.timeline && scan.timeline.length > 0 && (
        <div className="rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-5">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-[0.12em] text-[var(--glass-text-muted)]">Second-by-second</h3>
          <TimelineChart timeline={scan.timeline} moments={scan.moments ?? []} />
        </div>
      )}
    </div>
  );
}

function Readout({ label, value, suffix = "" }: { label: string; value: number | null; suffix?: string }) {
  return (
    <div className="rounded-xl border border-[var(--input-border)] bg-[var(--surface)] p-3">
      <p className="text-[10px] uppercase tracking-wide text-[var(--glass-text-dim)]">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-[var(--foreground)]">{value ?? "—"}<span className="text-xs font-normal text-[var(--glass-text-dim)]">{suffix}</span></p>
    </div>
  );
}

function HistoryList({ history, onOpen }: { history: ScanRow[]; onOpen: (s: ScanRow) => void }) {
  return (
    <div className="mt-8">
      <h3 className="mb-3 text-xs font-semibold uppercase tracking-[0.12em] text-[var(--glass-text-dim)]">Recent scans</h3>
      <div className="space-y-1.5">
        {history.slice(0, 8).map((s) => (
          <button key={s.id} onClick={() => s.status === "COMPLETE" && onOpen(s)}
            className="flex w-full items-center justify-between rounded-xl border border-[var(--input-border)] bg-[var(--surface)] px-4 py-2.5 text-left text-sm transition hover:border-[var(--color-primary)] disabled:opacity-60"
            disabled={s.status !== "COMPLETE"}>
            <span className="truncate text-[var(--foreground)]">{s.title ?? "Video"}</span>
            <span className="ml-3 shrink-0 text-xs text-[var(--glass-text-dim)]">
              {s.status === "COMPLETE" ? (s.viewOutlookTier ? OUTLOOK[s.viewOutlookTier].label : "Done") : s.status === "FAILED" ? "Failed" : "Scanning…"}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
