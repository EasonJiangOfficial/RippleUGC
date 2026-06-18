"use client";

/**
 * AdminSystemHealthTab — unified failure / health feed.
 *
 * Lists SystemAlert rows pulled from `/api/admin/alerts`. Lets the admin:
 *   - filter by severity / source / state (open vs resolved vs all) / free-text
 *   - expand a row to see the redacted context JSON + recent occurrences
 *   - resolve a row (POST /api/admin/alerts/[id]/resolve)
 *
 * Polls every 30 s when mounted so a freshly-recorded alert appears without
 * a refresh. Pure client component — server-side filtering lives in the
 * API route.
 */
import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertOctagon,
  AlertTriangle,
  Info,
  ShieldCheck,
  RefreshCw,
  Search,
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  Loader2,
  CircleDotDashed,
  Globe,
  Clock,
  Plug,
  Server,
  Layers,
} from "lucide-react";

type Severity = "INFO" | "WARN" | "ERROR" | "CRITICAL";

interface AlertRow {
  id: string;
  severity: Severity;
  source: string;
  code: string;
  message: string;
  context: unknown;
  contextTruncated: boolean;
  fingerprint: string;
  occurrenceCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  recentOccurrences: unknown;
  resolvedAt: string | null;
  resolvedBy: string | null;
  reopenCount: number;
  entityType: string | null;
  entityId: string | null;
}

interface AlertListResponse {
  rows: AlertRow[];
  total: number;
  limit: number;
  offset: number;
}

const POLL_MS = 30_000;
const PAGE_SIZE = 50;

const SEVERITY_META: Record<
  Severity,
  { label: string; icon: typeof Info; tone: string; ringTone: string }
> = {
  CRITICAL: {
    label: "Critical",
    icon: AlertOctagon,
    tone: "text-red-600 dark:text-red-400 bg-red-500/10",
    ringTone: "ring-red-500/20",
  },
  ERROR: {
    label: "Error",
    icon: AlertOctagon,
    tone: "text-orange-600 dark:text-orange-400 bg-orange-500/10",
    ringTone: "ring-orange-500/20",
  },
  WARN: {
    label: "Warn",
    icon: AlertTriangle,
    tone: "text-amber-600 dark:text-amber-400 bg-amber-500/10",
    ringTone: "ring-amber-500/20",
  },
  INFO: {
    label: "Info",
    icon: Info,
    tone: "text-blue-600 dark:text-blue-400 bg-blue-500/10",
    ringTone: "ring-blue-500/20",
  },
};

/**
 * Map a source string to a lucide icon by its registry prefix. Keeps the
 * chips visually parseable when there are many sources to choose from.
 * Falls back to `Layers` for anything unrecognized.
 */
function getSourceIcon(source: string): typeof Info {
  if (source.startsWith("worker/")) return CircleDotDashed;
  if (source.startsWith("api/")) return Globe;
  if (source.startsWith("cron/")) return Clock;
  if (source.startsWith("provider/")) return Plug;
  if (source.startsWith("internal/")) return Server;
  return Layers;
}

function formatRelative(iso: string): string {
  const dt = new Date(iso);
  const diffMs = Date.now() - dt.getTime();
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export default function AdminSystemHealthTab() {
  const [rows, setRows] = useState<AlertRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  // Filters
  const [severityFilter, setSeverityFilter] = useState<Severity[]>([]);
  // Multi-select: empty array means "all sources". Chip toggles add/remove.
  const [sourceFilter, setSourceFilter] = useState<string[]>([]);
  const [stateFilter, setStateFilter] = useState<"open" | "resolved" | "all">("open");
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);

  const buildQuery = useCallback(() => {
    const p = new URLSearchParams();
    if (severityFilter.length > 0) p.set("severity", severityFilter.join(","));
    // API accepts comma-separated `source=a,b,c` and matches with `IN`.
    if (sourceFilter.length > 0) p.set("source", sourceFilter.join(","));
    p.set("state", stateFilter);
    if (q) p.set("q", q);
    p.set("limit", String(PAGE_SIZE));
    p.set("offset", String(offset));
    return p.toString();
  }, [severityFilter, sourceFilter, stateFilter, q, offset]);

  const load = useCallback(
    async (opts: { quiet?: boolean } = {}): Promise<void> => {
      if (!opts.quiet) setLoading(true);
      else setRefreshing(true);
      try {
        const res = await fetch(`/api/admin/alerts?${buildQuery()}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as AlertListResponse;
        setRows(json.rows);
        setTotal(json.total);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load alerts");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [buildQuery],
  );

  // Initial + every-filter-change load.
  useEffect(() => {
    void load();
  }, [load]);

  // Polling — skips ticks while the tab is hidden (codex MEDIUM #12),
  // refreshes once on visibility return.
  useEffect(() => {
    const tick = (): void => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      void load({ quiet: true });
    };
    const iv = window.setInterval(tick, POLL_MS);
    const onVisible = (): void => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const handleResolve = async (id: string): Promise<void> => {
    setResolvingId(id);
    try {
      const res = await fetch(`/api/admin/alerts/${id}/resolve`, { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // Optimistic refresh — server filter state handles whether the row drops
      // out of the list (state=open) or stays (state=all).
      await load({ quiet: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to resolve alert");
    } finally {
      setResolvingId(null);
    }
  };

  const toggleSeverity = (sev: Severity): void => {
    setOffset(0);
    setSeverityFilter((cur) =>
      cur.includes(sev) ? cur.filter((s) => s !== sev) : [...cur, sev],
    );
  };

  const toggleSource = (source: string): void => {
    setOffset(0);
    setSourceFilter((cur) =>
      cur.includes(source) ? cur.filter((s) => s !== source) : [...cur, source],
    );
  };

  const clearSources = (): void => {
    setOffset(0);
    setSourceFilter([]);
  };

  // Track the union of all sources we've ever seen so chips don't disappear
  // when the user filters down to a set that excludes some of them.
  const [knownSources, setKnownSources] = useState<string[]>([]);
  useEffect(() => {
    setKnownSources((prev) => {
      const next = new Set(prev);
      for (const r of rows) next.add(r.source);
      return Array.from(next).sort();
    });
  }, [rows]);

  const sourceOptions = knownSources;

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className="space-y-4"
    >
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-5">
        <div className="flex items-start justify-between gap-3 mb-4 flex-wrap">
          <div>
            <h2 className="text-base font-semibold text-themed flex items-center gap-2">
              <AlertOctagon className="h-4 w-4 text-red-500" />
              System Health
            </h2>
            <p className="text-xs text-themed-muted mt-1">
              Unified worker / API / cron failure feed. Polls every 30 s. Open
              alerts: <span className="font-mono tabular-nums font-medium text-themed">{total}</span>.
            </p>
          </div>
          <button
            onClick={() => void load({ quiet: true })}
            className="text-xs text-themed-muted hover:text-themed flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--glass-border)] transition"
            disabled={refreshing}
          >
            {refreshing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </button>
        </div>

        {/* Filter bar */}
        <div className="flex flex-wrap items-center gap-2 mb-4">
          {(Object.keys(SEVERITY_META) as Severity[]).map((sev) => {
            const meta = SEVERITY_META[sev];
            const SevIcon = meta.icon;
            const active = severityFilter.includes(sev);
            return (
              <button
                key={sev}
                onClick={() => toggleSeverity(sev)}
                className={`text-xs inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md transition ${
                  active
                    ? `${meta.tone} ring-1 ${meta.ringTone}`
                    : "text-themed-muted hover:text-themed border border-[var(--glass-border)]"
                }`}
              >
                <SevIcon className="h-3 w-3" />
                {meta.label}
              </button>
            );
          })}

          <select
            value={stateFilter}
            onChange={(e) => {
              setOffset(0);
              setStateFilter(e.target.value as "open" | "resolved" | "all");
            }}
            className="text-xs px-2 py-1.5 rounded-md border border-[var(--glass-border)] bg-[var(--surface-secondary)] text-themed"
          >
            <option value="open">Open</option>
            <option value="resolved">Resolved</option>
            <option value="all">All</option>
          </select>

          <div className="relative">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-themed-dim pointer-events-none" />
            <input
              type="text"
              placeholder="Search message…"
              value={q}
              onChange={(e) => {
                setOffset(0);
                setQ(e.target.value);
              }}
              className="text-xs pl-7 pr-2 py-1.5 rounded-md border border-[var(--glass-border)] bg-[var(--surface-secondary)] text-themed w-44"
            />
          </div>
        </div>

        {/* Source chips — multi-select. Empty array == all sources. */}
        {sourceOptions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <button
              onClick={clearSources}
              className={`text-xs inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md transition ${
                sourceFilter.length === 0
                  ? "bg-[var(--surface-secondary)] text-themed ring-1 ring-[var(--glass-border)]"
                  : "text-themed-muted hover:text-themed border border-[var(--glass-border)]"
              }`}
              aria-pressed={sourceFilter.length === 0}
            >
              <Layers className="h-3 w-3" />
              All sources
            </button>
            {sourceOptions.map((s) => {
              const SourceIcon = getSourceIcon(s);
              const active = sourceFilter.includes(s);
              return (
                <button
                  key={s}
                  onClick={() => toggleSource(s)}
                  className={`text-xs inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md transition font-mono ${
                    active
                      ? "bg-[var(--surface-secondary)] text-themed ring-1 ring-[var(--glass-border)]"
                      : "text-themed-muted hover:text-themed border border-[var(--glass-border)]"
                  }`}
                  aria-pressed={active}
                >
                  <SourceIcon className="h-3 w-3" />
                  {s}
                </button>
              );
            })}
          </div>
        )}

        {/* Rows */}
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-5 w-5 animate-spin text-themed-dim" />
          </div>
        ) : error ? (
          <div className="text-center py-10 text-xs text-red-500">{error}</div>
        ) : rows.length === 0 ? (
          <div className="text-center py-12 text-sm text-themed-dim flex flex-col items-center gap-2">
            <ShieldCheck className="h-6 w-6 text-emerald-500" />
            <div>No {stateFilter === "open" ? "open" : ""} alerts.</div>
          </div>
        ) : (
          <div className="space-y-1.5">
            {rows.map((r) => {
              const meta = SEVERITY_META[r.severity];
              const Icon = meta.icon;
              const expanded = expandedId === r.id;
              const isResolved = r.resolvedAt !== null;
              return (
                <div
                  key={r.id}
                  className={`rounded-md border border-[var(--glass-border)] transition ${
                    isResolved ? "opacity-60" : ""
                  }`}
                >
                  <button
                    onClick={() => setExpandedId(expanded ? null : r.id)}
                    className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-[var(--surface-secondary)] transition"
                  >
                    <span className={`inline-flex items-center justify-center h-7 w-7 rounded-md ${meta.tone}`}>
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-mono text-themed-dim">{r.source}</span>
                        <span className="text-[10px] uppercase tracking-wide font-mono text-themed-dim">
                          {r.code}
                        </span>
                        {r.occurrenceCount > 1 && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--surface-secondary)] text-themed-muted font-mono tabular-nums">
                            ×{r.occurrenceCount}
                          </span>
                        )}
                        {r.reopenCount > 0 && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 font-mono tabular-nums">
                            reopened ×{r.reopenCount}
                          </span>
                        )}
                        {isResolved && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                            resolved
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-themed line-clamp-2 mt-0.5">
                        {r.message}
                      </div>
                      <div className="text-[10px] text-themed-dim mt-0.5">
                        first {formatRelative(r.firstSeenAt)} · last {formatRelative(r.lastSeenAt)}
                        {r.entityType && r.entityId && (
                          <>
                            {" · "}
                            <span className="font-mono">
                              {r.entityType}:{r.entityId.slice(0, 8)}…
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <ChevronDown
                      className={`h-4 w-4 text-themed-dim transition-transform ${expanded ? "rotate-180" : ""}`}
                    />
                  </button>

                  {expanded && (
                    <div className="border-t border-[var(--glass-border)] px-3 py-3 space-y-3 bg-[var(--surface-secondary)]">
                      {r.contextTruncated && (
                        <div className="text-[10px] text-amber-600 dark:text-amber-400 flex items-center gap-1">
                          <AlertTriangle className="h-3 w-3" />
                          Context was redacted + truncated for size: original payload exceeded the 16 KB cap.
                        </div>
                      )}
                      <details>
                        <summary className="text-[10px] font-mono text-themed-dim cursor-pointer flex items-center gap-1">
                          <ChevronRight className="h-3 w-3" />
                          context
                        </summary>
                        <pre className="text-[10px] text-themed font-mono whitespace-pre-wrap break-all max-h-64 overflow-y-auto bg-black/5 dark:bg-white/5 rounded p-2 mt-1">
                          {JSON.stringify(r.context, null, 2)}
                        </pre>
                      </details>
                      {Array.isArray(r.recentOccurrences) && r.recentOccurrences.length > 0 && (
                        <details>
                          <summary className="text-[10px] font-mono text-themed-dim cursor-pointer flex items-center gap-1">
                            <ChevronRight className="h-3 w-3" />
                            recent occurrences
                          </summary>
                          <ul className="text-[10px] text-themed font-mono mt-1 space-y-0.5">
                            {(r.recentOccurrences as { at: string; excerpt: string }[]).map((e, i) => (
                              <li key={`${e.at}-${i}`}>
                                <span className="text-themed-dim">{e.at}</span> {e.excerpt}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                      <div className="flex items-center gap-2 pt-1">
                        {!isResolved ? (
                          <button
                            onClick={() => void handleResolve(r.id)}
                            disabled={resolvingId === r.id}
                            className="text-xs inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 transition disabled:opacity-50"
                          >
                            {resolvingId === r.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-3 w-3" />
                            )}
                            Resolve
                          </button>
                        ) : (
                          <span className="text-[10px] text-themed-dim">
                            Will auto-reopen if the same failure mode fires again.
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Pagination */}
        {total > PAGE_SIZE && (
          <div className="flex items-center justify-between mt-4 text-xs text-themed-muted">
            <span>
              Page <span className="font-mono tabular-nums">{currentPage}</span> /{" "}
              <span className="font-mono tabular-nums">{totalPages}</span> ·{" "}
              <span className="font-mono tabular-nums">{total}</span> total
            </span>
            <div className="flex items-center gap-2">
              <button
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                className="px-2 py-1 rounded-md border border-[var(--glass-border)] disabled:opacity-50"
              >
                Prev
              </button>
              <button
                disabled={offset + PAGE_SIZE >= total}
                onClick={() => setOffset(offset + PAGE_SIZE)}
                className="px-2 py-1 rounded-md border border-[var(--glass-border)] disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
}
