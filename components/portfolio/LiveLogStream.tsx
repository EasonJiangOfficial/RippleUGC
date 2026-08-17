"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";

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

/**
 * Build the polling URL from an endpoint + tuple cursor. Exported for unit
 * tests — verifies that we always send `(since, sinceId)` correctly without
 * needing a full jsdom mount of the component.
 */
export function buildPollUrl(
  endpoint: string,
  since: string | null,
  sinceId: string | null,
): string {
  const parts: string[] = [];
  if (since) parts.push(`since=${encodeURIComponent(since)}`);
  if (sinceId) parts.push(`sinceId=${encodeURIComponent(sinceId)}`);
  if (parts.length === 0) return endpoint;
  const sep = endpoint.includes("?") ? "&" : "?";
  return `${endpoint}${sep}${parts.join("&")}`;
}

interface Props {
  /** URL that returns `{ job, logs }`. Append-only — supports `?since=`. */
  endpoint: string;
  /** Force polling on regardless of the returned job status. */
  alwaysPoll?: boolean;
  /** Optional ceiling on rows retained in memory (oldest dropped). */
  maxRowsRetained?: number;
  /** Optional className for the outer container. */
  className?: string;
  /**
   * When true (default), a 401/403 response stops the poll permanently —
   * appropriate for the creator's public magic-link page where 401 means
   * the link expired and continuing to poll is wasted load. Set to false
   * for admin routes where 401/403 may be a transient session refresh and
   * the admin would expect the page to recover automatically.
   */
  stopOnAuthFailure?: boolean;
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
  stopOnAuthFailure = true,
}: Props) {
  const [rows, setRows] = useState<LiveLogRow[]>([]);
  const [job, setJob] = useState<LiveLogJob | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Tuple cursor: (timestamp, id) so we don't skip rows that share a
  // millisecond with the last row we received. The backend ANDs `id > sinceId`
  // for same-timestamp rows; without this, a chatty Claude burst easily
  // drops boundary rows (see __tests__/api/portfolio-logs.test.ts).
  const sinceRef = useRef<string | null>(null);
  const sinceIdRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const autoScrollRef = useRef<boolean>(true);
  // Live-set guards setState after unmount (an in-flight fetch resolving
  // post-unmount otherwise warns + leaks). `mountedRef` is read inside
  // fetchOnce; `abortRef` lets us cancel the in-flight fetch directly.
  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);

  const fetchOnce = useCallback(async (): Promise<LiveLogJob | null> => {
    // Always abort any prior in-flight request before starting a new one —
    // overlapping polls (timer + immediate drain) can otherwise interleave.
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const url = buildPollUrl(endpoint, sinceRef.current, sinceIdRef.current);
      const res = await fetch(url, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!mountedRef.current) return null;
      if (!res.ok) {
        // Don't spam errors on transient 401/429 — surface only the first.
        if (res.status === 401 || res.status === 403) {
          setError("Session expired or invalid link.");
          // Only stop polling on auth failure when explicitly opted in
          // (default: creator status page where 401 means expired magic
          // link). For admin routes, a 401/403 may be a transient session
          // hiccup; keep polling so the page recovers automatically once
          // the session refreshes.
          if (stopOnAuthFailure) {
            return {
              id: "",
              status: "FAILED",
              startedAt: null,
              finishedAt: null,
              durationMs: null,
              errorPhase: null,
              errorMessage: null,
            };
          }
          return null;
        }
        if (res.status !== 429) {
          setError(`Request failed (${res.status})`);
        }
        return null;
      }
      const data = (await res.json()) as LogsResponse;
      if (!mountedRef.current) return null;
      if (data.logs.length > 0) {
        const last = data.logs[data.logs.length - 1];
        sinceRef.current = last.timestamp;
        sinceIdRef.current = last.id;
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
      // Abort errors are intentional (unmount / overlapping poll) — don't
      // surface them as a network error.
      if ((e as { name?: string }).name === "AbortError") return null;
      if (mountedRef.current) {
        setError(`Network error: ${(e as Error).message ?? "unknown"}`);
      }
      return null;
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [endpoint, maxRowsRetained, stopOnAuthFailure]);

  // Initial fetch + polling loop.
  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async (): Promise<void> => {
      if (!active) return;
      const j = await fetchOnce();
      if (!active) return;
      const isTerminal = j && TERMINAL.has(j.status);
      if (isTerminal && !alwaysPoll) {
        // One extra "drain" poll after seeing terminal state — the worker
        // marks the job SUCCEEDED/FAILED BEFORE its `finally` flushes the
        // last log batch, so a poll landing in that gap stops without the
        // trailing rows. Wait one POLL_MS and re-fetch once more; if there
        // are no new rows it's a no-op. The drain itself doesn't reschedule.
        timer = setTimeout(async () => {
          if (!active) return;
          await fetchOnce();
        }, POLL_MS);
        return;
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();

    return () => {
      active = false;
      mountedRef.current = false;
      if (timer) clearTimeout(timer);
      abortRef.current?.abort();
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
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={20} className="text-themed-muted" />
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
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
              <span>Building: {job.status}</span>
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
          <span className="flex items-center gap-1 text-[var(--color-danger)]">
            <AlertTriangle className="h-3 w-3" /> {error}
          </span>
        )}
      </div>

      {/* Log body */}
      <div
        ref={containerRef}
        onScroll={onScroll}
        className="max-h-80 overflow-y-auto rounded-lg border border-themed bg-[var(--loud)]/85 p-3 font-mono text-[11px] leading-relaxed text-themed-muted"
        role="log"
        aria-live="polite"
      >
        {rows.length === 0 && (
          <p className="text-themed-muted">Waiting for build output…</p>
        )}
        {rows.map((r, i) => {
          const isLatest = i === rows.length - 1;
          return (
            <div
              key={r.id}
              className={`whitespace-pre-wrap ${levelClass(r.level)} ${isLatest ? "" : "opacity-80"}`}
            >
              {r.level === "PHASE" ? (
                <span className="my-1 inline-block w-full border-y border-[color-mix(in_srgb,var(--link)_30%,transparent)] bg-[color-mix(in_srgb,var(--link)_10%,transparent)] px-2 py-1 text-[var(--loud-link)]">
                  ▸ {r.message}
                </span>
              ) : (
                <>
                  <span className="mr-2 text-themed-muted">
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
      return "text-[var(--color-danger)]";
    case "WARN":
      return "text-[var(--color-warning)]";
    case "INFO":
      return "text-[var(--color-success)]";
    case "STDERR":
      return "text-[var(--color-danger)]/80";
    case "STDOUT":
      return "text-themed-muted/85";
    default:
      return "text-themed-muted";
  }
}

function levelTagClass(level: string): string {
  switch (level) {
    case "ERROR":
      return "text-[var(--color-danger)] font-semibold";
    case "WARN":
      return "text-[var(--color-warning)] font-semibold";
    case "INFO":
      return "text-[var(--color-success)] font-semibold";
    case "STDERR":
      return "text-[var(--color-danger)]";
    case "STDOUT":
      return "text-themed-muted";
    default:
      return "text-themed-muted";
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
