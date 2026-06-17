"use client";

/**
 * VideoFeedback — the creator "AI Video Feedback" page: a premium dark
 * brain-response studio. Submit a video (pick a post / paste a link / upload),
 * it scans on Sapient's API, and the results render as a rich dark dashboard
 * (ScanResults): outlook, manipulation/sovereignty, conversion-risk, breakdown,
 * per-second activation, predicted attention, insights, brain map.
 *
 * Full-bleed dark island done right (negates AppLayout's padding at every
 * breakpoint → fills edge-to-edge, no seam). Mac-only per owner ask.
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
  AlertTriangle,
} from "lucide-react";
import dynamic from "next/dynamic";
import { ScanResults, type ScanResultsData } from "./ScanResults";

// r3f can't SSR — the draggable 3D brain loads client-only.
const Brain3D = dynamic(() => import("./Brain3D"), {
  ssr: false,
  loading: () => <div className="h-[340px] w-full animate-pulse rounded-2xl bg-white/[0.03]" />,
});

type Tab = "posts" | "link" | "upload";
type Phase = "input" | "submitting" | "scanning" | "done" | "error";

interface ScanRow extends ScanResultsData {
  id: string;
  status: "QUEUED" | "RUNNING" | "COMPLETE" | "FAILED";
  errorMessage: string | null;
}
interface MyVideo {
  id: string;
  platforms: string[];
  caption: string | null;
  thumbnailUrl: string | null;
  videoUrl: string | null;
  viewCount: number;
}

function platformAbbrev(p: string): string {
  return p === "INSTAGRAM" ? "IG" : p === "TIKTOK" ? "TT" : p === "YOUTUBE" ? "YT" : p === "FACEBOOK" ? "FB" : p.slice(0, 2).toUpperCase();
}

const OUTLOOK_LABEL: Record<string, string> = {
  above: "Above your usual range",
  around: "Around your usual range",
  under: "Below your usual range",
};

export function VideoFeedback() {
  const [isMac, setIsMac] = useState<boolean | null>(null);
  useEffect(() => {
    const ua = navigator.userAgent + " " + (navigator.platform ?? "");
    setIsMac(/Mac/i.test(ua) && !/iPhone|iPad|iPod/i.test(ua));
  }, []);

  if (isMac === null) {
    return <Shell><div className="flex justify-center py-24"><Loader2 className="h-6 w-6 animate-spin text-white/40" /></div></Shell>;
  }
  if (!isMac) return <MacGate />;
  return <Shell><Feedback /></Shell>;
}

function Shell({ children }: { children: React.ReactNode }) {
  // Full-bleed dark studio: negate AppLayout's content padding at each
  // breakpoint so the deep background fills edge-to-edge (no seam/gutter).
  return (
    <div
      className="-mx-4 -my-6 min-h-screen text-white sm:-mx-6 lg:-mx-10 lg:-my-8 xl:-mx-14 2xl:-mx-20 2xl:-my-10"
      style={{ background: "radial-gradient(120% 80% at 50% -10%, #14152a 0%, #0a0a12 45%, #07070b 100%)" }}
    >
      <div className="mx-auto max-w-5xl px-5 py-10 sm:px-6 lg:px-10">{children}</div>
    </div>
  );
}

function MacGate() {
  return (
    <Shell>
      <div className="mx-auto max-w-md py-28 text-center">
        <Brain className="mx-auto h-10 w-10 text-indigo-400" />
        <h1 className="mt-5 text-2xl font-semibold">AI Video Feedback is Mac-only for now</h1>
        <p className="mt-3 text-sm leading-relaxed text-white/55">
          The brain-response studio is tuned for Mac during early access. Open it on a Mac to score your videos and get neural feedback.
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
        if (scan.status === "COMPLETE") { setResult(scan); setPhase("done"); void loadHistory(); return; }
        if (scan.status === "FAILED") { setError(scan.errorMessage ?? "The scan failed. Try a different/public video URL."); setPhase("error"); return; }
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
      const r = await fetch("/api/sapient/scans", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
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
      const presign = await fetch("/api/sapient/upload-url", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filename: file.name, contentType: file.type }) });
      const pd = await presign.json().catch(() => ({}));
      if (!presign.ok || !pd.uploadUrl || !pd.publicUrl) throw new Error(typeof pd.error === "string" ? pd.error : "Upload setup failed");
      const put = await fetch(pd.uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
      if (!put.ok) throw new Error("Upload failed");
      await submit({ source: "UPLOAD", videoUrl: pd.publicUrl, title: file.name });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed"); setPhase("error");
    }
  }, [submit]);

  const reset = () => { setPhase("input"); setResult(null); setError(null); };

  // Opening a past scan from history re-fetches the FULL detail row (the list
  // endpoint returns only a summary — no timeline/manipulation/insights).
  const openScan = useCallback(async (id: string) => {
    try {
      const r = await fetch(`/api/sapient/scans/${id}`);
      if (r.ok) { setResult((await r.json()) as ScanRow); setPhase("done"); }
    } catch {/* non-fatal */}
  }, []);

  return (
    <div>
      <header className="mb-8 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-300"><Brain className="h-5 w-5" /></div>
        <div>
          <h1 className="text-xl font-semibold tracking-tight">AI Video Feedback</h1>
          <p className="text-xs text-white/45">Brain-response feedback on your videos, before you post.</p>
        </div>
      </header>

      <AnimatePresence mode="wait">
        {phase === "input" && (
          <motion.div key="input" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <div className="mb-6"><Brain3D idle height={340} /></div>
            <InputPanel
              tab={tab} setTab={setTab}
              linkUrl={linkUrl} setLinkUrl={setLinkUrl}
              myVideos={myVideos}
              onSubmitLink={() => submit({ source: "URL", videoUrl: linkUrl.trim(), title: "Pasted link" })}
              onPickVideo={(v) => v.videoUrl && submit({ source: "PLATFORM_POST", videoUrl: v.videoUrl, sourceId: v.id, title: v.caption ?? v.platforms.join(" · ") })}
              onUpload={onUpload}
            />
            {history.length > 0 && <HistoryList history={history} onOpen={(id) => void openScan(id)} />}
          </motion.div>
        )}

        {(phase === "submitting" || phase === "scanning") && (
          <motion.div key="loading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="py-24 text-center">
            <div className="relative mx-auto h-16 w-16">
              <motion.div className="absolute inset-0 rounded-full bg-indigo-500/20" animate={{ scale: [1, 1.4, 1], opacity: [0.6, 0, 0.6] }} transition={{ duration: 2, repeat: Infinity }} />
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-indigo-500/15"><Brain className="h-7 w-7 text-indigo-300" /></div>
            </div>
            <p className="mt-6 text-sm font-medium">{phase === "submitting" ? "Sending your video to the brain-response engine…" : "Scanning — reading attention, emotion, intent second by second…"}</p>
            <p className="mt-1.5 text-xs text-white/40">This takes a couple of minutes. You can leave — it&apos;ll be in your history.</p>
          </motion.div>
        )}

        {phase === "error" && (
          <motion.div key="error" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="rounded-2xl border border-rose-500/30 bg-rose-500/[0.06] p-6">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 text-rose-400" />
              <div>
                <p className="text-sm font-medium text-rose-200">Couldn&apos;t finish the scan</p>
                <p className="mt-1 text-sm text-white/55">{error}</p>
                <button onClick={reset} className="mt-4 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-medium hover:bg-white/15">Try another video</button>
              </div>
            </div>
          </motion.div>
        )}

        {phase === "done" && result && (
          <motion.div key="done" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
            <ScanResults scan={result} onReset={reset} />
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
    <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-1.5">
      <div className="flex gap-1 rounded-xl bg-black/30 p-1">
        {tabs.map(({ id, label, Icon }) => (
          <button key={id} onClick={() => props.setTab(id)}
            className={`flex flex-1 items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium transition-colors ${props.tab === id ? "bg-indigo-500/20 text-indigo-200" : "text-white/50 hover:text-white/80"}`}>
            <Icon className="h-4 w-4" />{label}
          </button>
        ))}
      </div>
      <div className="p-5">
        {props.tab === "link" && (
          <div className="space-y-3">
            <p className="text-sm text-white/55">Paste a public video link — a Google Drive share, or a direct TikTok / Instagram video URL.</p>
            <div className="flex gap-2">
              <input value={props.linkUrl} onChange={(e) => props.setLinkUrl(e.target.value)} placeholder="https://…"
                className="flex-1 rounded-xl border border-white/10 bg-black/30 px-4 py-2.5 text-sm text-white placeholder-white/30 outline-none focus:border-indigo-400/50" />
              <button onClick={props.onSubmitLink} disabled={!/^https?:\/\//.test(props.linkUrl.trim())}
                className="rounded-xl bg-indigo-500 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-400 disabled:opacity-40">
                <Sparkles className="mr-1.5 inline h-4 w-4" />Scan
              </button>
            </div>
          </div>
        )}
        {props.tab === "upload" && (
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-white/15 py-12 text-center hover:border-indigo-400/40">
            <Upload className="h-7 w-7 text-white/40" />
            <span className="mt-3 text-sm font-medium">Drop a video or click to upload</span>
            <span className="mt-1 text-xs text-white/40">MP4 / MOV — we generate a private link and scan it.</span>
            <input type="file" accept="video/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) props.onUpload(f); }} />
          </label>
        )}
        {props.tab === "posts" && (
          <div>
            {props.myVideos === null ? (
              <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-white/30" /></div>
            ) : props.myVideos.length === 0 ? (
              <p className="py-10 text-center text-sm text-white/45">No connected-account videos yet. Use “Paste a link” or “Upload”.</p>
            ) : (
              <div className="grid max-h-[58vh] grid-cols-3 gap-2 overflow-y-auto pr-1 sm:grid-cols-4 lg:grid-cols-5">
                {props.myVideos.map((v) => (
                  <button key={v.id} onClick={() => props.onPickVideo(v)}
                    className="group relative overflow-hidden rounded-lg border border-white/10 bg-black/30 text-left transition-colors hover:border-indigo-400/50">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {v.thumbnailUrl ? <img src={v.thumbnailUrl} alt="" className="aspect-[9/16] w-full object-cover opacity-90 group-hover:opacity-100" /> : <div className="aspect-[9/16] w-full bg-white/5" />}
                    <div className="absolute left-1 top-1 flex gap-0.5">
                      {v.platforms.map((p) => (<span key={p} className="rounded bg-black/65 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-white backdrop-blur-sm">{platformAbbrev(p)}</span>))}
                    </div>
                    <div className="p-1.5">
                      <p className="truncate text-[10px] text-white/55">{v.caption ?? v.platforms.join(" · ")}</p>
                      <p className="text-[9px] text-white/35">{v.viewCount.toLocaleString()} views</p>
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

function HistoryList({ history, onOpen }: { history: ScanRow[]; onOpen: (id: string) => void }) {
  return (
    <div className="mt-8">
      <h3 className="mb-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-white/40">Recent scans</h3>
      <div className="space-y-1.5">
        {history.slice(0, 8).map((s) => (
          <button key={s.id} onClick={() => s.status === "COMPLETE" && onOpen(s.id)}
            className="flex w-full items-center justify-between rounded-xl border border-white/[0.08] bg-white/[0.02] px-4 py-2.5 text-left text-sm hover:bg-white/[0.05] disabled:opacity-60"
            disabled={s.status !== "COMPLETE"}>
            <span className="truncate text-white/70">{s.title ?? "Video"}</span>
            <span className="ml-3 shrink-0 text-xs text-white/40">
              {s.status === "COMPLETE" ? (s.viewOutlookTier ? OUTLOOK_LABEL[s.viewOutlookTier] : "Done") : s.status === "FAILED" ? "Failed" : "Scanning…"}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
