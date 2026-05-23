"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, AlertTriangle } from "lucide-react";

/** Polling cadence while the build is still running. */
const POLL_MS = 2000;

/** One row from the portfolio_job_logs table (serialized). */
export interface LiveLogRow {
  id: string;
  timestamp: string;
  level: string;
  message: string;
}

/** Minimal job snapshot returned alongside the logs. */
export interface LiveLogJob {
  id: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  errorPhase: string | null;
  errorMessage: string | null;
}

interface LogsResponse {
  job: LiveLogJob | null;
  logs: LiveLogRow[];
}

/** Terminal states — polling stops once one is hit. */
const TERMINAL = new Set([
  "SUCCEEDED",
  "FAILED",
  "NEEDS_APPROVAL",
]);

interface Props {
  /** URL that returns `{ job, logs }`. Append-only — supports `?since=`. */
  endpoint: string;
  /** Force polling on regardless of the returned job status. */
  alwaysPoll?: boolean;
  /** Optional ceiling on rows retained in memory (oldest dropped). */
  maxRowsRetained?: number;
  /** Optional className for the outer container. */
  className?: string;
}

/**
 * Live build-log stream.
 *
 * Polls `endpoint` every 2s while the job is non-terminal. Sends the latest
 * `timestamp` we have seen as `?since=` so subsequent polls return only new
 * rows. Auto-scrolls to the bottom as new lines arrive — but freezes the
 * scroll when the user manually scrolls up (mirrors how browser devtools'
 * console behaves so an admin can copy a specific line without it sliding).
 *
 * Renders a monospace, terminal-styled output. Distinct color per `level`:
 *   - PHASE → highlighted divider
 *   - INFO / WARN / ERROR → semantic colors
 *   - STDOUT / STDERR → dim (the bulk of the volume)
 */
export function LiveLogStream({
  endpoint,
  alwaysPoll,
  maxRowsRetained = 5000,
  className = "",
}: Props) {
  const [rows, setRows] = useState<LiveLogRow[]>([]);
  const [job, setJob] = useState<LiveLogJob | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const sinceRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const autoScrollRef = useRef<boolean>(true);

  const fetchOnce = useCallback(async (): Promise<LiveLogJob | null> => {
    try {
      const url = sinceRef.current
        ? `${endpoint}${endpoint.includes("?") ? "&" : "?"}since=${encodeURIComponent(sinceRef.current)}`
        : endpoint;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        // Don't spam errors on transient 401/429 — surface only the first.
        if (res.status === 401) {
          setError("Session expired or invalid link.");
        } else if (res.status !== 429) {
          setError(`Request failed (${res.status})`);
        }
        return null;
      }
      const data = (await res.json()) as LogsResponse;
      if (data.logs.length > 0) {
        sinceRef.current = data.logs[data.logs.length - 1].timestamp;
        setRows((prev) => {
          const merged = [...prev, ...data.logs];
          // Drop oldest if we are over the in-memory cap.
          return merged.length > maxRowsRetained
            ? merged.slice(merged.length - maxRowsRetained)
            : merged;
        });
      }
      setJob(data.job);
      setError(null);
      return data.job;
    } catch (e) {
      setError(`Network error: ${(e as Error).message ?? "unknown"}`);
      return null;
    } finally {
      setLoading(false);
    }
  }, [endpoint, maxRowsRetained]);

  // Initial fetch + polling loop.
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async (): Promise<void> => {
      if (!active) return;
      const j = await fetchOnce();
      if (!active) return;
      const isTerminal = j && TERMINAL.has(j.status);
      if (isTerminal && !alwaysPoll) return;
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [fetchOnce, alwaysPoll]);

  // Auto-scroll to bottom on new rows — unless the user scrolled up manually.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !autoScrollRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [rows]);

  const onScroll = (): void => {
    const el = containerRef.current;
    if (!el) return;
    const atBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    autoScrollRef.current = atBottom;
  };

  if (loading && rows.length === 0 && !job) {
    return (
      <div className={`flex justify-center py-10 ${className}`}>
        <Loader2 className="h-5 w-5 animate-spin text-themed-muted" />
      </div>
    );
  }

  return (
    <div className={className}>
      {/* Header */}
      <div className="mb-2 flex items-center justify-between text-xs">
        <div className="flex items-center gap-2 text-themed-muted">
          {job && !TERMINAL.has(job.status) && (
            <>
              <Loader2 className="h-3 w-3 animate-spin text-blue-500" />
              <span>Building — {job.status}</span>
            </>
          )}
          {job && TERMINAL.has(job.status) && (
            <span>
              {job.status}
              {job.durationMs ? ` · ${Math.round(job.durationMs / 1000)}s` : ""}
            </span>
          )}
          {!job && <span>No job yet</span>}
        </div>
        {error && (
          <span className="flex items-center gap-1 text-red-500">
            <AlertTriangle className="h-3 w-3" /> {error}
          </span>
        )}
      </div>

      {/* Log body */}
      <div
        ref={containerRef}
        onScroll={onScroll}
        className="max-h-80 overflow-y-auto rounded-lg border border-themed bg-black/85 p-3 font-mono text-[11px] leading-relaxed text-zinc-300"
        role="log"
        aria-live="polite"
      >
        {rows.length === 0 && (
          <p className="text-zinc-500">Waiting for build output…</p>
        )}
        {rows.map((r, i) => {
          const isLatest = i === rows.length - 1;
          return (
            <div
              key={r.id}
              className={`whitespace-pre-wrap ${levelClass(r.level)} ${isLatest ? "" : "opacity-80"}`}
            >
              {r.level === "PHASE" ? (
                <span className="my-1 inline-block w-full border-y border-blue-500/30 bg-blue-500/10 px-2 py-1 text-blue-300">
                  ▸ {r.message}
                </span>
              ) : (
                <>
                  <span className="mr-2 text-zinc-500">
                    {formatTime(r.timestamp)}
                  </span>
                  <span className={`mr-2 ${levelTagClass(r.level)}`}>
                    {r.level}
                  </span>
                  <span>{r.message}</span>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function levelClass(level: string): string {
  switch (level) {
    case "ERROR":
      return "text-red-400";
    case "WARN":
      return "text-amber-400";
    case "INFO":
      return "text-emerald-300";
    case "STDERR":
      return "text-rose-300/80";
    case "STDOUT":
      return "text-zinc-300/85";
    default:
      return "text-zinc-300";
  }
}

function levelTagClass(level: string): string {
  switch (level) {
    case "ERROR":
      return "text-red-400 font-semibold";
    case "WARN":
      return "text-amber-400 font-semibold";
    case "INFO":
      return "text-emerald-400 font-semibold";
    case "STDERR":
      return "text-rose-400";
    case "STDOUT":
      return "text-zinc-500";
    default:
      return "text-zinc-500";
  }
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    const h = String(d.getHours()).padStart(2, "0");
    const m = String(d.getMinutes()).padStart(2, "0");
    const s = String(d.getSeconds()).padStart(2, "0");
    return `${h}:${m}:${s}`;
  } catch {
    return "--:--:--";
  }
}
