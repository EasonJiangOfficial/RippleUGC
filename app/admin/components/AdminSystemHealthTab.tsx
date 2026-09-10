"use client";

/**
 * AdminSystemHealthTab — unified failure / health feed, plus user feedback.
 *
 * Lists SystemAlert rows pulled from `/api/admin/alerts`. Lets the admin:
 *   - filter by severity / source / state (open vs resolved vs all) / free-text
 *   - expand a row to see the redacted context JSON + recent occurrences
 *   - resolve a row (POST /api/admin/alerts/[id]/resolve)
 *
 * Polls every 30 s when mounted so a freshly-recorded alert appears without
 * a refresh. Pure client component — server-side filtering lives in the
 * API route.
 *
 * The retired standalone Feedback tab now renders BELOW the System Health
 * content here (own section, divider + heading) — the owner asked to
 * combine the two admin surfaces. `AdminFeedbackTab` is reused as-is (own
 * polling/filters/actions untouched); this file only adds the mount point.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import { motion } from "framer-motion";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertOctagon,
  AlertCircle,
  AlertTriangle,
  Info,
  ShieldCheck,
  RefreshCw,
  Search,
  ChevronDown,
  ChevronRight,
  CheckCircle2,

  CircleDotDashed,
  Globe,
  Clock,
  Plug,
  Server,
  Layers,
  LayoutDashboard,
  ListFilter,
  Flame,
  Activity,
  BarChart3,
  ArrowUpDown,
  Archive,
  MessageSquare,
} from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { StatCard } from "@/components/ui/StatCard";
import { chartTooltipStyle } from "./AdminUI";
import { AdminSubViewTabs, AdminSegmented } from "./AdminPrimitives";
import type { SubViewItem, SegmentedOption } from "./AdminPrimitives";
import AdminDebugArchive from "./AdminDebugArchive";
import AdminFeedbackTab from "./AdminFeedbackTab";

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

/**
 * One (source, code) fold of the feed — see the GROUPING note in
 * app/api/admin/alerts/route.ts.
 *
 * `alertCount` is the whole point: an incident that hits N entities opens N
 * SystemAlert rows sharing one source/code (the Google Drive auth failure
 * opened 22, one per watch folder). Ungrouped, that reads as 22 incidents;
 * grouped, it is one row that says "22 alerts".
 */
export interface AlertGroup {
  key: string;
  source: string;
  code: string;
  severity: Severity;
  alertCount: number;
  occurrenceCount: number;
  openCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

interface AlertGroupListResponse {
  groups: AlertGroup[];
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
  // CRITICAL is deliberately the ONLY filled chip in the scale. Everything else
  // is a soft tint of its hue, so the eye lands on a critical row first.
  //
  // It used to be byte-identical to ERROR (same icon, same tinted danger
  // plate), which made the two indistinguishable in the feed. That is
  // load-bearing now that rows are GROUPED: a group reports the WORST severity
  // it folds and the list sorts worst-first, so if CRITICAL renders like ERROR
  // the entire ranking is invisible and the owner has to read every line.
  CRITICAL: {
    label: "Critical",
    icon: AlertOctagon,
    tone: "text-[var(--danger-fill-label)] bg-[var(--danger-fill)]",
    ringTone: "ring-[color-mix(in_srgb,var(--color-danger)_40%,transparent)]",
  },
  ERROR: {
    label: "Error",
    icon: AlertCircle,
    tone: "text-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)]",
    ringTone: "ring-[color-mix(in_srgb,var(--color-danger)_20%,transparent)]",
  },
  WARN: {
    label: "Warn",
    icon: AlertTriangle,
    tone: "text-[var(--color-warning)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)]",
    ringTone: "ring-[color-mix(in_srgb,var(--color-warning)_20%,transparent)]",
  },
  INFO: {
    label: "Info",
    icon: Info,
    tone: "text-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]",
    ringTone: "ring-[color-mix(in_srgb,var(--color-primary)_20%,transparent)]",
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

// ─── Optimistic resolve overlay ─────────────────────────────────────────────

/**
 * One operator resolve that this client has applied locally but the server has
 * not echoed back yet. Keyed by SystemAlert id in {@link ResolveOverlay}.
 */
export interface OptimisticResolve {
  /** Epoch ms at which the operator clicked Resolve. */
  at: number;
  /** Audit label to show until the server row carries its own `resolvedBy`. */
  by: string;
}

export type ResolveOverlay = Record<string, OptimisticResolve | undefined>;

/** How long a pending overlay entry is kept before it is dropped as inert. */
const OVERLAY_TTL_MS = 10 * 60_000;

/** What one alert row should RENDER as, once pending resolves are folded in. */
export interface ResolveViewState {
  resolvedAt: string | null;
  resolvedBy: string | null;
  /** True while this client's resolve is optimistic (server not yet echoed). */
  pending: boolean;
  /** The condition fired AGAIN after the operator resolved it — see below. */
  reopenedSinceResolve: boolean;
}

/**
 * Fold the pending resolves into one server row. ONE definition: the flat feed
 * and the member rows inside an expanded group both render through it.
 *
 * WHY IT HAS TO BE SHARED. `AlertGroupCard` fetches its member rows once, on
 * first expand, and never refetches them. Resolving a member therefore used to
 * change nothing on screen — `handleResolve` reloads the GROUP list, not the
 * members — so the row an operator had just closed kept its "Resolve" button
 * and no "resolved" chip until the group was collapsed and reopened. Applying
 * the overlay where the row renders fixes that for both call sites at once.
 *
 * ⚠️ THE OVERLAY MUST NEVER OUTRANK THE SERVER ON A REOPEN. `recordAlert`'s
 * ON CONFLICT clears `resolvedAt` and bumps `reopenCount` the moment the same
 * fingerprint fires again (lib/alerts/record.ts:258-270), so an operator who
 * resolves a STILL-BROKEN condition must watch it come straight back. A naive
 * "once clicked, render it resolved" would hide exactly the case the operator
 * most needs to see. So a server row whose `lastSeenAt` is at or after the
 * click instant WINS: the row renders open again and `reopenedSinceResolve`
 * is set so the UI can say why instead of silently flipping back.
 *
 * The tie (`lastSeenAt === click`) is deliberately read as reopened. Every
 * ambiguity here resolves towards showing a live alert, never towards hiding
 * one.
 */
export function resolveViewState(
  r: Pick<AlertRow, "id" | "resolvedAt" | "resolvedBy" | "lastSeenAt">,
  overlay: ResolveOverlay,
): ResolveViewState {
  const pendingResolve = overlay[r.id];
  const serverState: ResolveViewState = {
    resolvedAt: r.resolvedAt,
    resolvedBy: r.resolvedBy,
    pending: false,
    reopenedSinceResolve: false,
  };
  if (!pendingResolve) return serverState;
  // The server already agrees — its audit stamp is the authoritative one.
  if (r.resolvedAt !== null) return serverState;

  const lastSeen = Date.parse(r.lastSeenAt);
  if (Number.isFinite(lastSeen) && lastSeen >= pendingResolve.at) {
    return {
      resolvedAt: null,
      resolvedBy: null,
      pending: false,
      reopenedSinceResolve: true,
    };
  }
  return {
    resolvedAt: new Date(pendingResolve.at).toISOString(),
    resolvedBy: pendingResolve.by,
    pending: true,
    reopenedSinceResolve: false,
  };
}

/** Drop overlay entries older than the TTL. Returns the SAME object when nothing changed. */
export function pruneResolveOverlay(
  overlay: ResolveOverlay,
  now: number = Date.now(),
): ResolveOverlay {
  const live = Object.entries(overlay).filter(
    ([, v]) => v !== undefined && now - v.at < OVERLAY_TTL_MS,
  );
  if (live.length === Object.keys(overlay).length) return overlay;
  return Object.fromEntries(live) as ResolveOverlay;
}

/**
 * Human label for `resolvedBy`. The whole point of the column is that the feed
 * "can always tell a machine-closed row from a human-closed one"
 * (lib/alerts/auto-resolve.ts) — which it could not, because nothing rendered
 * it. Machine closers write `auto/<reason>` and keep it verbatim; a human close
 * stores the admin's user id, which is not worth printing raw (it stays in the
 * `title` for anyone who needs it).
 */
export function formatResolvedBy(by: string | null): string {
  if (!by) return "unknown";
  return by.startsWith("auto/") ? by : "an admin";
}

// ─── Overview sub-view ──────────────────────────────────────────────────────

type SubView = "overview" | "feed" | "archive";
type TimeWindow = "24h" | "7d" | "30d";

/** Filters the Overview can push into the Feed sub-view (deep-links). */
interface DrillOpts {
  severity?: Severity[];
  sources?: string[];
  state?: "open" | "resolved" | "all";
  q?: string;
  expandFingerprint?: string;
}

interface AnomalyRow {
  id: string;
  code: string;
  severity: Severity;
  message: string;
  entityType: string | null;
  entityId: string | null;
  context: unknown;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrenceCount: number;
}

interface SummaryResponse {
  open: { info: number; warn: number; error: number; critical: number };
  new24h: number;
  resolved24h: number;
  openCritical: number;
  openError: number;
  openWarn: number;
  anomalies: AnomalyRow[];
  activeAnomalyCount: number;
  activeOutageCount: number;
}

interface TypeRow {
  fingerprint: string;
  source: string;
  code: string;
  severity: Severity;
  message: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolved: boolean;
}

interface AggregateResponse {
  window: TimeWindow;
  since: string;
  bySource: { source: string; count: number }[];
  byType: TypeRow[];
}

interface RatesResponse {
  window: TimeWindow;
  hours: string[];
  series: { hour: string; count: number }[];
  byFingerprint: Record<string, number[]>;
}

const SUBVIEW_ITEMS: readonly SubViewItem<SubView>[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "feed", label: "Feed", icon: ListFilter },
  // Read-only archive of the retired manual Debug tab's DebugRequest rows (#181).
  { id: "archive", label: "Archive", icon: Archive },
];

const WINDOW_OPTIONS: readonly SegmentedOption<TimeWindow>[] = [
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
];

/** Severity → chart/sparkline colour (severity is the only colour we spend).
    Semantic tokens, not the pre-V2 Tailwind literals these used to be: the
    hue is the signal, so it stays danger/warn/info, but it now follows the
    theme. CRITICAL and ERROR share the danger token and are separated by the
    label and the sort order, as they already were by two near-identical reds. */
const SEVERITY_HEX: Record<Severity, string> = {
  CRITICAL: "var(--color-danger)",
  ERROR: "var(--chart-3)",
  WARN: "var(--color-warning)",
  INFO: "var(--chart-1)",
};

/** One-line description of an anomaly for the banner headline. */
function describeAnomaly(a: AnomalyRow): string {
  const ctx = (a.context ?? {}) as Record<string, unknown>;
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const area = a.entityId ?? "system";
  if (a.code === "ANOMALY_SPIKE") {
    const last = num(ctx.lastHourCount);
    const base = num(ctx.baseline);
    if (last !== null && base !== null && base > 0) {
      return `${area}: ${(last / base).toFixed(1)}× baseline`;
    }
    return `${area}: spike`;
  }
  if (a.code === "ANOMALY_OUTAGE") return `${area}: sustained outage`;
  if (a.code === "ANOMALY_INFLUX") {
    const total = num(ctx.total);
    const mean = num(ctx.hourlyMean24h);
    if (total !== null && mean !== null && mean > 0) {
      return `global influx: ${(total / mean).toFixed(1)}× hourly mean`;
    }
    return "global alert influx";
  }
  return a.message;
}

/** Format an "YYYY-MM-DD-HH" bucket key for an x-axis tick. */
function formatHourTick(hour: string, win: TimeWindow): string {
  if (!hour || hour.length < 13) return hour;
  return win === "24h" ? `${hour.slice(11, 13)}:00` : hour.slice(5, 10);
}

/** Tiny inline SVG sparkline (cheaper than a recharts instance per table row). */
function Sparkline({ values, color }: { values: number[]; color: string }): ReactElement {
  const w = 72;
  const h = 20;
  if (values.length === 0) return <svg width={w} height={h} aria-hidden />;
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? w / (values.length - 1) : w;
  const points = values
    .map((v, i) => `${(i * step).toFixed(1)},${(h - (v / max) * (h - 2) - 1).toFixed(1)}`)
    .join(" ");
  return (
    <svg width={w} height={h} aria-hidden className="overflow-visible">
      <polyline
        points={points}
        fill="none"
        stroke={color}
        strokeWidth={1.25}
        strokeLinejoin="round"
        strokeLinecap="round"
        opacity={0.9}
      />
    </svg>
  );
}

function AlertsOverview({ onDrill }: { onDrill: (opts: DrillOpts) => void }): ReactElement {
  const [timeWindow, setTimeWindow] = useState<TimeWindow>("24h");
  const [summary, setSummary] = useState<SummaryResponse | null>(null);
  const [aggregate, setAggregate] = useState<AggregateResponse | null>(null);
  const [rates, setRates] = useState<RatesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [typeSort, setTypeSort] = useState<"count" | "lastSeenAt">("count");

  const load = useCallback(
    async (opts: { quiet?: boolean } = {}): Promise<void> => {
      if (!opts.quiet) setLoading(true);
      try {
        const [sRes, aRes, rRes] = await Promise.all([
          fetch("/api/admin/alerts/summary"),
          fetch(`/api/admin/alerts/aggregate?window=${timeWindow}`),
          fetch(`/api/admin/alerts/rates?window=${timeWindow}`),
        ]);
        if (!sRes.ok || !aRes.ok || !rRes.ok) {
          throw new Error(`HTTP ${sRes.status}/${aRes.status}/${rRes.status}`);
        }
        setSummary((await sRes.json()) as SummaryResponse);
        setAggregate((await aRes.json()) as AggregateResponse);
        setRates((await rRes.json()) as RatesResponse);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load overview");
      } finally {
        setLoading(false);
      }
    },
    [timeWindow],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const tick = (): void => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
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

  const topSources = useMemo(
    () => (aggregate?.bySource ?? []).slice(0, 8),
    [aggregate],
  );

  const sortedTypes = useMemo(() => {
    const list = [...(aggregate?.byType ?? [])];
    list.sort((a, b) =>
      typeSort === "count"
        ? b.count - a.count
        : new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime(),
    );
    return list;
  }, [aggregate, typeSort]);

  const worst = summary?.anomalies?.[0] ?? null;
  const hasRed =
    (summary?.openCritical ?? 0) > 0 || (summary?.activeOutageCount ?? 0) > 0;
  const hasAmber = (summary?.activeAnomalyCount ?? 0) > 0;
  const showBanner = hasRed || hasAmber;

  const rateHasData = (rates?.series ?? []).some((p) => p.count > 0);

  if (loading && !summary) {
    return (
      <div className="flex items-center justify-center py-16">
        <RippleLoader variant="inline" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Time-range control */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-xs text-themed-muted">
          Windowed error observability. Rates + areas + types below span the
          selected range.
        </p>
        <AdminSegmented
          options={WINDOW_OPTIONS}
          value={timeWindow}
          onChange={setTimeWindow}
          ariaLabel="Overview time range"
          size="sm"
        />
      </div>

      {error && (
        <div className="rounded-xl border border-themed bg-[var(--surface)] p-4 text-xs text-[var(--color-danger)]">
          {error}
        </div>
      )}

      {/* "What's on fire now" banner */}
      {showBanner && summary && (
        <div
          className={`rounded-xl border border-themed bg-[var(--surface)] p-4 border-l-4 ${
            hasRed ? "border-l-red-500" : "border-l-amber-500"
          }`}
        >
          <div className="flex items-start gap-3">
            <span
              className={`inline-flex items-center justify-center h-8 w-8 rounded-md ${
                hasRed
                  ? "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)]"
                  : "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]"
              }`}
            >
              <Flame className="h-4 w-4" />
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-themed">
                {hasRed ? "Active incident" : "Anomaly detected"}
              </div>
              {worst && (
                <div className="text-xs text-themed-muted mt-0.5">
                  Worst:{" "}
                  <span className="font-mono">{describeAnomaly(worst)}</span>
                  {" · started "}
                  {formatRelative(worst.firstSeenAt)}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 mt-2">
                <button
                  onClick={() =>
                    onDrill({ severity: ["CRITICAL"], sources: [], state: "open" })
                  }
                  className="text-label inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)] hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] transition font-mono tabular-nums"
                >
                  <AlertOctagon className="h-3 w-3" />
                  {summary.openCritical} open critical
                </button>
                <button
                  onClick={() =>
                    onDrill({
                      sources: ["internal/anomaly"],
                      severity: [],
                      state: "open",
                    })
                  }
                  className="text-label inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] hover:bg-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] transition font-mono tabular-nums"
                >
                  <Activity className="h-3 w-3" />
                  {summary.activeAnomalyCount} active{" "}
                  {summary.activeAnomalyCount === 1 ? "anomaly" : "anomalies"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Severity stat strip */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <StatCard
            label="Open Critical"
            value={summary.openCritical}
            icon={AlertOctagon}
            tone="danger"
          />
          <StatCard
            label="Open Error"
            value={summary.openError}
            icon={AlertOctagon}
            tone="danger"
          />
          <StatCard
            label="Open Warn"
            value={summary.openWarn}
            icon={AlertTriangle}
            tone="warn"
          />
          <StatCard label="New (24h)" value={summary.new24h} icon={Activity} />
          <StatCard
            label="Resolved (24h)"
            value={summary.resolved24h}
            icon={CheckCircle2}
            tone="ok"
          />
        </div>
      )}

      {/* Error RATE over time */}
      <Card className="p-5">
        <div className="flex items-center gap-2 mb-4">
          <Activity className="h-4 w-4 text-themed-dim" />
          <h3 className="text-caption text-themed">Error rate</h3>
          <span className="text-label text-themed-dim">occurrences / hour</span>
        </div>
        {rateHasData ? (
          <ResponsiveContainer width="100%" height={220}>
            <AreaChart data={rates?.series ?? []}>
              <defs>
                <linearGradient id="alertRateGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--color-danger)" stopOpacity={0.35} />
                  <stop offset="100%" stopColor="var(--color-danger)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis
                dataKey="hour"
                tickFormatter={(h: string) => formatHourTick(h, timeWindow)}
                tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                axisLine={{ stroke: "var(--glass-border)" }}
                tickLine={false}
                minTickGap={40}
              />
              <YAxis
                tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                axisLine={{ stroke: "var(--glass-border)" }}
                tickLine={false}
                allowDecimals={false}
                width={32}
              />
              <Tooltip
                contentStyle={chartTooltipStyle}
                labelFormatter={(label) => formatHourTick(String(label), timeWindow)}
              />
              <Area
                type="monotone"
                dataKey="count"
                name="Occurrences"
                stroke="var(--color-danger)"
                fill="url(#alertRateGrad)"
                strokeWidth={2}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex flex-col items-center justify-center py-12 text-xs text-themed-dim gap-2">
            <ShieldCheck className="h-6 w-6 text-[var(--color-success)]" />
            No occurrences recorded in this window yet.
          </div>
        )}
      </Card>

      {/* Error AREAS (by source) */}
      <Card className="p-5">
        <div className="flex items-center gap-2 mb-4">
          <BarChart3 className="h-4 w-4 text-themed-dim" />
          <h3 className="text-caption text-themed">Error areas</h3>
          <span className="text-label text-themed-dim">by source · click to filter the feed</span>
        </div>
        {topSources.length > 0 ? (
          <ResponsiveContainer width="100%" height={Math.max(140, topSources.length * 34)}>
            <BarChart data={topSources} layout="vertical" margin={{ left: 8, right: 16 }}>
              <CartesianGrid horizontal={false} strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis
                type="number"
                tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                axisLine={{ stroke: "var(--glass-border)" }}
                tickLine={false}
                allowDecimals={false}
              />
              <YAxis
                type="category"
                dataKey="source"
                width={150}
                tick={{ fill: "var(--glass-text-muted)", fontSize: 10 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip contentStyle={chartTooltipStyle} cursor={{ fill: "var(--surface-secondary)" }} />
              <Bar
                dataKey="count"
                name="Occurrences"
                fill="var(--chart-neutral)"
                radius={[0, 4, 4, 0]}
                className="cursor-pointer"
                onClick={(data) => {
                  const src = (data as { source?: string } | undefined)?.source;
                  if (src) onDrill({ sources: [src], state: "open" });
                }}
              />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <div className="text-center py-10 text-xs text-themed-dim">No data yet.</div>
        )}
      </Card>

      {/* Error TYPES (by code / fingerprint) */}
      <Card className="p-5">
        <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-themed-dim" />
            <h3 className="text-caption text-themed">Error types</h3>
            <span className="text-label text-themed-dim">click a row to drill into the feed</span>
          </div>
          <button
            onClick={() => setTypeSort((s) => (s === "count" ? "lastSeenAt" : "count"))}
            className="text-label inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-[var(--glass-border)] text-themed-muted hover:text-themed transition"
          >
            <ArrowUpDown className="h-3 w-3" />
            Sort: {typeSort === "count" ? "Count" : "Last seen"}
          </button>
        </div>
        {sortedTypes.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-micro uppercase text-themed-dim border-b border-[var(--glass-border)]">
                  <th className="text-left font-medium py-2 pr-3">Source · Code</th>
                  <th className="text-left font-medium py-2 pr-3">Sev</th>
                  <th className="text-right font-medium py-2 pr-3">Count</th>
                  <th className="text-left font-medium py-2 pr-3">First</th>
                  <th className="text-left font-medium py-2 pr-3">Last</th>
                  <th className="text-left font-medium py-2">Trend</th>
                </tr>
              </thead>
              <tbody>
                {sortedTypes.map((t) => {
                  const meta = SEVERITY_META[t.severity] ?? SEVERITY_META.INFO;
                  return (
                    <tr
                      key={t.fingerprint}
                      onClick={() =>
                        onDrill({
                          sources: [t.source],
                          state: "all",
                          expandFingerprint: t.fingerprint,
                        })
                      }
                      className={`border-b border-[var(--glass-border)] last:border-0 cursor-pointer hover:bg-[var(--surface-secondary)] transition ${
                        t.resolved ? "opacity-60" : ""
                      }`}
                    >
                      <td className="py-2 pr-3">
                        <div className="font-mono text-themed-dim">{t.source}</div>
                        <div className="font-mono text-micro uppercase text-themed-dim">
                          {t.code}
                        </div>
                      </td>
                      <td className="py-2 pr-3">
                        <span className={`text-micro px-1.5 py-0.5 rounded-full ${meta.tone}`}>
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums text-themed">
                        {t.count.toLocaleString()}
                      </td>
                      <td className="py-2 pr-3 text-themed-dim whitespace-nowrap">
                        {formatRelative(t.firstSeenAt)}
                      </td>
                      <td className="py-2 pr-3 text-themed-dim whitespace-nowrap">
                        {formatRelative(t.lastSeenAt)}
                      </td>
                      <td className="py-2">
                        <Sparkline
                          values={rates?.byFingerprint?.[t.fingerprint] ?? []}
                          color={SEVERITY_HEX[t.severity] ?? SEVERITY_HEX.INFO}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-center py-10 text-xs text-themed-dim">
            No error types recorded in this window yet.
          </div>
        )}
      </Card>
    </div>
  );
}

/**
 * One SystemAlert row: collapsed summary + expandable context / recent
 * occurrences / resolve action.
 *
 * Extracted so the flat feed and the expanded body of a grouped row render the
 * SAME markup instead of two drifting copies of it.
 */
function AlertRowCard({
  r,
  expandedId,
  onToggleExpand,
  resolvingId,
  onResolve,
  overlay = {},
}: {
  r: AlertRow;
  expandedId: string | null;
  onToggleExpand: (id: string | null) => void;
  resolvingId: string | null;
  onResolve: (id: string) => Promise<void>;
  /** Pending operator resolves — see resolveViewState. */
  overlay?: ResolveOverlay;
}): ReactElement {
  // `severity` is a plain String column (prisma/schema.prisma), not an enum, so
  // an unrecognised value must degrade instead of throwing on `meta.icon` and
  // taking the whole tab down. AlertGroupCard already carried this fallback.
  const meta = SEVERITY_META[r.severity] ?? SEVERITY_META.INFO;
  const Icon = meta.icon;
  const expanded = expandedId === r.id;
  const view = resolveViewState(r, overlay);
  const isResolved = view.resolvedAt !== null;
  return (
    <div
      key={r.id}
      className={`rounded-md border border-[var(--glass-border)] transition ${
        isResolved ? "opacity-60" : ""
      }`}
    >
      <button
        onClick={() => onToggleExpand(expanded ? null : r.id)}
        className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-[var(--surface-secondary)] transition"
      >
        <span className={`inline-flex items-center justify-center h-7 w-7 rounded-md ${meta.tone}`}>
          <Icon className="h-3.5 w-3.5" />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-mono text-themed-dim">{r.source}</span>
            <span className="text-micro uppercase font-mono text-themed-dim">
              {r.code}
            </span>
            {r.occurrenceCount > 1 && (
              <span className="text-micro px-1.5 py-0.5 rounded-full bg-[var(--surface-secondary)] text-themed-muted font-mono tabular-nums">
                ×{r.occurrenceCount}
              </span>
            )}
            {r.reopenCount > 0 && (
              <span className="text-micro px-1.5 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] font-mono tabular-nums">
                reopened ×{r.reopenCount}
              </span>
            )}
            {isResolved && (
              <span className="text-micro px-1.5 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]">
                {view.pending ? "resolving…" : "resolved"}
              </span>
            )}
            {view.reopenedSinceResolve && (
              <span className="text-micro px-1.5 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]">
                fired again since you resolved it
              </span>
            )}
          </div>
          <div className="text-xs text-themed line-clamp-2 mt-0.5">
            {r.message}
          </div>
          <div className="text-micro text-themed-dim mt-0.5">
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
            <div className="text-micro text-[var(--color-warning)] flex items-center gap-1">
              <AlertTriangle className="h-3 w-3" />
              Context was redacted + truncated for size: original payload exceeded the 16 KB cap.
            </div>
          )}
          <details>
            <summary className="text-micro font-mono text-themed-dim cursor-pointer flex items-center gap-1">
              <ChevronRight className="h-3 w-3" />
              context
            </summary>
            <pre className="text-micro text-themed font-mono whitespace-pre-wrap break-all max-h-64 overflow-y-auto bg-[var(--surface-hover)] rounded p-2 mt-1">
              {JSON.stringify(r.context, null, 2)}
            </pre>
          </details>
          {Array.isArray(r.recentOccurrences) && r.recentOccurrences.length > 0 && (
            <details>
              <summary className="text-micro font-mono text-themed-dim cursor-pointer flex items-center gap-1">
                <ChevronRight className="h-3 w-3" />
                recent occurrences
              </summary>
              <ul className="text-micro text-themed font-mono mt-1 space-y-0.5">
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
                onClick={() => void onResolve(r.id)}
                disabled={resolvingId === r.id}
                className="text-xs inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] hover:bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] transition disabled:opacity-50"
              >
                {resolvingId === r.id ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
                ) : (
                  <CheckCircle2 className="h-3 w-3" />
                )}
                Resolve
              </button>
            ) : (
              <span className="text-micro text-themed-dim">
                Resolved by{" "}
                <span className="font-mono" title={view.resolvedBy ?? undefined}>
                  {formatResolvedBy(view.resolvedBy)}
                </span>
                {view.resolvedAt && <> · {formatRelative(view.resolvedAt)}</>}
                {view.pending && " (saving…)"}
                {" · "}
                Will auto-reopen if the same failure mode fires again.
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * One grouped feed row: every open alert sharing a (source, code), folded into
 * a single line. Expanding it fetches the member rows on demand and renders
 * them with the same AlertRowCard the flat feed uses.
 *
 * This is the fix for the misread that motivated grouping: 22 CRITICAL rows
 * from ONE Google Drive incident looked like 22 users needing to reconnect
 * Drive. Here it is one CRITICAL line that says "22 alerts".
 */
export function AlertGroupCard({
  group,
  stateFilter,
  expanded,
  onToggle,
  expandedId,
  onToggleExpand,
  resolvingId,
  onResolve,
  overlay = {},
}: {
  group: AlertGroup;
  stateFilter: "open" | "resolved" | "all";
  expanded: boolean;
  onToggle: () => void;
  expandedId: string | null;
  onToggleExpand: (id: string | null) => void;
  resolvingId: string | null;
  onResolve: (id: string) => Promise<void>;
  /** Pending operator resolves — see resolveViewState. */
  overlay?: ResolveOverlay;
}): ReactElement {
  const [members, setMembers] = useState<AlertRow[] | null>(null);
  const [membersError, setMembersError] = useState<string | null>(null);
  /**
   * Which (source, code, state) the cached `members` were fetched for. The
   * effect below used to short-circuit on `members !== null`, which pinned the
   * member list to whatever the state filter was on the FIRST expand — flipping
   * the feed Open → All left an already-open group showing its stale open-only
   * rows and its stale counts.
   */
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const memberKey = `${group.source}|${group.code}|${stateFilter}`;
  const meta = SEVERITY_META[group.severity] ?? SEVERITY_META.INFO;
  const Icon = meta.icon;
  const SourceIcon = getSourceIcon(group.source);
  const fullyResolved = group.openCount === 0;

  // Member rows are fetched only when the group is opened — the collapsed feed
  // costs two aggregate queries no matter how many rows it folds.
  useEffect(() => {
    if (!expanded || loadedKey === memberKey) return;
    let cancelled = false;
    setMembers(null);
    setMembersError(null);
    const p = new URLSearchParams({
      source: group.source,
      code: group.code,
      state: stateFilter,
      limit: "200",
    });
    fetch(`/api/admin/alerts?${p.toString()}`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<AlertListResponse>;
      })
      .then((json) => {
        if (!cancelled) {
          setMembers(json.rows ?? []);
          setLoadedKey(memberKey);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setMembersError(
            err instanceof Error ? err.message : "Failed to load alerts",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, loadedKey, memberKey, group.source, group.code, stateFilter]);

  return (
    <div
      className={`rounded-md border border-[var(--glass-border)] transition ${
        fullyResolved ? "opacity-60" : ""
      }`}
    >
      <button
        onClick={onToggle}
        aria-expanded={expanded}
        className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-[var(--surface-secondary)] transition"
      >
        <span
          className={`inline-flex items-center justify-center h-7 w-7 shrink-0 rounded-md ${meta.tone}`}
        >
          <Icon className="h-3.5 w-3.5" />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 text-xs font-mono text-themed">
              <SourceIcon className="h-3 w-3 text-themed-dim" />
              {group.source}
            </span>
            <span className="text-micro uppercase font-mono text-themed-dim">
              {group.code}
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap mt-1">
            {/* The headline number: distinct alerts folded into this one line. */}
            <span className="text-micro px-1.5 py-0.5 rounded-full bg-[var(--surface-secondary)] text-themed font-mono tabular-nums">
              {group.alertCount} {group.alertCount === 1 ? "alert" : "alerts"}
            </span>
            <span className="text-micro px-1.5 py-0.5 rounded-full bg-[var(--surface-secondary)] text-themed-muted font-mono tabular-nums">
              ×{group.occurrenceCount.toLocaleString()}
            </span>
            {fullyResolved ? (
              <span className="text-micro px-1.5 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]">
                resolved
              </span>
            ) : (
              stateFilter === "all" &&
              group.openCount < group.alertCount && (
                <span className="text-micro px-1.5 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] font-mono tabular-nums">
                  {group.openCount} open
                </span>
              )
            )}
          </div>
          <div className="text-micro text-themed-dim mt-0.5">
            first {formatRelative(group.firstSeenAt)} · last{" "}
            {formatRelative(group.lastSeenAt)}
          </div>
        </div>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-themed-dim transition-transform ${
            expanded ? "rotate-180" : ""
          }`}
        />
      </button>

      {expanded && (
        <div className="border-t border-[var(--glass-border)] p-3 space-y-1.5 bg-[var(--surface-secondary)]">
          {membersError ? (
            <div className="text-xs text-[var(--color-danger)] py-2">{membersError}</div>
          ) : members === null ? (
            <div className="flex items-center gap-2 py-2 text-xs text-themed-dim">
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
              Loading {group.alertCount}{" "}
              {group.alertCount === 1 ? "alert" : "alerts"}…
            </div>
          ) : (
            members.map((r) => (
              <AlertRowCard
                key={r.id}
                r={r}
                expandedId={expandedId}
                onToggleExpand={onToggleExpand}
                resolvingId={resolvingId}
                onResolve={onResolve}
                overlay={overlay}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}

export default function AdminSystemHealthTab() {
  const [subView, setSubView] = useState<SubView>("overview");
  const [pendingExpandFp, setPendingExpandFp] = useState<string | null>(null);
  const [rows, setRows] = useState<AlertRow[]>([]);
  // Grouped mode is the DEFAULT. One incident routinely opens many rows (the
  // fingerprint folds entityType+entityId), and the flat feed made a single
  // Google Drive auth failure read as 22 separate CRITICAL incidents.
  const [grouped, setGrouped] = useState(true);
  const [groups, setGroups] = useState<AlertGroup[]>([]);
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  /**
   * Resolves this client has applied locally, folded into every row that
   * renders (see resolveViewState). Written BEFORE the POST so the row flips
   * on click, and rolled back when the POST fails so the row comes back open
   * rather than lying about a close that never happened.
   */
  const [resolveOverlay, setResolveOverlay] = useState<ResolveOverlay>({});
  /**
   * A failed ACTION, kept apart from `error` (a failed LOAD) on purpose. The
   * two used to share one state, and the feed renders `error` INSTEAD of the
   * list — so a refused resolve blanked the whole board and left the operator
   * staring at "HTTP 403" with no rows at all. A failed action must put the row
   * back, not take the other rows away.
   */
  const [actionError, setActionError] = useState<string | null>(null);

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
    if (grouped) p.set("group", "1");
    return p.toString();
  }, [severityFilter, sourceFilter, stateFilter, q, offset, grouped]);

  const load = useCallback(
    async (opts: { quiet?: boolean } = {}): Promise<void> => {
      if (!opts.quiet) setLoading(true);
      else setRefreshing(true);
      try {
        const res = await fetch(`/api/admin/alerts?${buildQuery()}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        // The route returns `groups` in grouped mode and `rows` otherwise;
        // reading both off one parse keeps this independent of which mode the
        // in-flight request was built for (the toggle can flip mid-fetch).
        const json = (await res.json()) as Partial<
          AlertListResponse & AlertGroupListResponse
        >;
        setRows(json.rows ?? []);
        setGroups(json.groups ?? []);
        setTotal(json.total ?? 0);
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

  /**
   * Resolve one alert.
   *
   * OPTIMISTIC, WITH A REAL ROLLBACK. The overlay entry is written before the
   * request so the row flips the instant it is clicked — including a member row
   * inside an expanded group, which `load()` alone never touches. Any non-2xx
   * (a 403 for a scoped admin who lost the grant, a 404, a 500) REMOVES the
   * entry again, so the row returns to open and the error is surfaced. The
   * overlay never survives the server disagreeing: resolveViewState hands
   * authority back to the server row as soon as it carries its own
   * `resolvedAt`, or as soon as the alert fires again.
   */
  const handleResolve = async (id: string): Promise<void> => {
    const at = Date.now();
    setResolvingId(id);
    setActionError(null);
    setResolveOverlay((cur) => ({
      ...pruneResolveOverlay(cur, at),
      [id]: { at, by: "admin" },
    }));
    try {
      const res = await fetch(`/api/admin/alerts/${id}/resolve`, { method: "POST" });
      if (!res.ok) {
        throw new Error(
          res.status === 403
            ? "Not allowed to resolve alerts (page:system-health)"
            : `Could not resolve that alert (HTTP ${res.status})`,
        );
      }
      // Server filter state decides whether the row drops out of the list
      // (state=open) or stays with its authoritative resolvedAt (state=all).
      await load({ quiet: true });
    } catch (err) {
      // PUT THE ROW BACK. A failed resolve that left the row looking closed
      // would be the worst outcome on this board.
      setResolveOverlay((cur) => {
        const next = { ...cur };
        delete next[id];
        return next;
      });
      setActionError(
        err instanceof Error ? err.message : "Failed to resolve alert",
      );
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

  // Deep-link from the Overview into the Feed, pre-filtered. Resets pagination
  // and switches sub-view in one shot.
  const goToFeed = useCallback((opts: DrillOpts): void => {
    setOffset(0);
    if (opts.severity !== undefined) setSeverityFilter(opts.severity);
    if (opts.sources !== undefined) setSourceFilter(opts.sources);
    if (opts.state !== undefined) setStateFilter(opts.state);
    if (opts.q !== undefined) setQ(opts.q);
    setExpandedId(null);
    setPendingExpandFp(opts.expandFingerprint ?? null);
    setSubView("feed");
  }, []);

  // Once the deep-linked rows land, auto-expand the requested fingerprint.
  useEffect(() => {
    if (!pendingExpandFp) return;
    const match = rows.find((r) => r.fingerprint === pendingExpandFp);
    if (match) {
      setExpandedId(match.id);
      setPendingExpandFp(null);
    }
  }, [rows, pendingExpandFp]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className="space-y-4"
    >
      <AdminSubViewTabs
        items={SUBVIEW_ITEMS}
        active={subView}
        onChange={setSubView}
        ariaLabel="System health view"
      />

      {subView === "overview" ? (
        <AlertsOverview onDrill={goToFeed} />
      ) : subView === "archive" ? (
        <AdminDebugArchive />
      ) : (
      <Card className="p-5">
        <div className="flex items-start justify-between gap-3 mb-4 flex-wrap">
          <div>
            <h2 className="text-body-sm text-themed flex items-center gap-2">
              <AlertOctagon className="h-4 w-4 text-themed-dim" />
              System Health
            </h2>
            <p className="text-xs text-themed-muted mt-1">
              Unified worker / API / cron failure feed. Polls every 30 s.{" "}
              {grouped ? "Problem types" : "Alerts"}:{" "}
              <span className="font-mono tabular-nums font-medium text-themed">
                {total}
              </span>
              .
            </p>
          </div>
          <button
            onClick={() => void load({ quiet: true })}
            className="text-xs text-themed-muted hover:text-themed flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--glass-border)] transition"
            disabled={refreshing}
          >
            {refreshing ? (
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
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

          {/* Grouping toggle. ON collapses every alert sharing a source/code
              into one line, so a multi-entity incident reads as ONE problem. */}
          <button
            onClick={() => {
              setOffset(0);
              setExpandedGroupKey(null);
              setExpandedId(null);
              setGrouped((v) => !v);
            }}
            aria-pressed={grouped}
            title={
              grouped
                ? "Grouped: one line per source/code"
                : "Flat: one line per alert row"
            }
            className={`text-xs inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md transition ${
              grouped
                ? "bg-[var(--surface-secondary)] text-themed ring-1 ring-[var(--glass-border)]"
                : "text-themed-muted hover:text-themed border border-[var(--glass-border)]"
            }`}
          >
            <Layers className="h-3 w-3" />
            Group by type
          </button>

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

        {/* A failed action — shown ALONGSIDE the feed, never instead of it. */}
        {actionError && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-3 py-2 text-xs text-[var(--color-danger)]">
            <span className="min-w-0">{actionError}</span>
            <button
              onClick={() => setActionError(null)}
              className="text-micro shrink-0 underline underline-offset-2"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Rows */}
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <RippleLoader variant="inline" />
          </div>
        ) : error ? (
          <div className="text-center py-10 text-xs text-[var(--color-danger)]">{error}</div>
        ) : (grouped ? groups.length : rows.length) === 0 ? (
          <div className="text-center py-12 text-sm text-themed-dim flex flex-col items-center gap-2">
            <ShieldCheck className="h-6 w-6 text-[var(--color-success)]" />
            <div>No {stateFilter === "open" ? "open" : ""} alerts.</div>
          </div>
        ) : grouped ? (
          <div className="space-y-1.5">
            {groups.map((g) => (
              <AlertGroupCard
                key={g.key}
                group={g}
                stateFilter={stateFilter}
                expanded={expandedGroupKey === g.key}
                onToggle={() =>
                  setExpandedGroupKey(expandedGroupKey === g.key ? null : g.key)
                }
                expandedId={expandedId}
                onToggleExpand={setExpandedId}
                resolvingId={resolvingId}
                onResolve={handleResolve}
                overlay={resolveOverlay}
              />
            ))}
          </div>
        ) : (
          <div className="space-y-1.5">
            {rows.map((r) => (
              <AlertRowCard
                key={r.id}
                r={r}
                expandedId={expandedId}
                onToggleExpand={setExpandedId}
                resolvingId={resolvingId}
                onResolve={handleResolve}
                overlay={resolveOverlay}
              />
            ))}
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
      </Card>
      )}

      {/* ── Feedback (merged from the retired standalone Feedback tab) ─── */}
      <div className="border-t border-[var(--glass-border)] pt-6 mt-2">
        <h2 className="text-body-sm text-themed flex items-center gap-2 mb-4">
          <MessageSquare className="h-4 w-4 text-themed-dim" />
          Feedback
        </h2>
        <AdminFeedbackTab />
      </div>
    </motion.div>
  );
}
