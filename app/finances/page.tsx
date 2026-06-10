"use client";

import { useEffect, useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { VideoLinks } from "@/components/ui/VideoLinks";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import {
  PaymentControlModal,
  type PaymentControlState,
} from "@/components/finances/PaymentControlModal";
import {
  toggleSelection,
  selectAll,
  deselectAll,
  clearSelection,
  getMasterCheckboxState,
  type FinancesBulkAction,
} from "@/lib/finances/selection";
import { applyBulkAction } from "@/lib/finances/bulk-apply";
import {
  buildEarningsChartData,
  buildEarningsCsv,
  monthSummaryLabel,
} from "@/lib/finances/earnings-report";
import { buildProjectionConeData } from "@/lib/finances/projection-cone";
import { motion, AnimatePresence } from "framer-motion";
import {
  AreaChart,
  Area,
  ComposedChart,
  Line,
  ReferenceLine,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  DollarSign,
  TrendingUp,
  Video as VideoIcon,
  Calendar,
  Download,
  ChevronDown,
  Eye,
  ArrowUpDown,
  Instagram,
  RefreshCw,
  Youtube,
  Pencil,
  CheckSquare,
  EyeOff,
  RotateCcw,
  X,
} from "lucide-react";
import { useToast } from "@/lib/toast-context";
import {
  endOfDay,
  endOfMonth,
  endOfWeek,
  endOfYear,
  format,
  startOfDay,
  startOfMonth,
  startOfWeek,
  startOfYear,
} from "date-fns";

type TimePeriod = "day" | "week" | "month" | "year" | "all" | "custom";
type SortBy = "date" | "earnings" | "views";
/**
 * Display-only income lens. "current" renders the page EXACTLY as before
 * (and sends the exact same request). "projected"/"realistic" swap the
 * headline totals + per-campaign lines to the server-computed projection
 * (lib/finances/projection.ts) — they never feed payouts or pay cycles.
 */
type IncomeView = "current" | "projected" | "realistic";

/**
 * Cap on the number of payments a single bulk action can touch. Matches
 * the legacy bulk-override flow and prevents the client from fanning out
 * thousands of PATCH requests if a user accidentally selects everything.
 */
const MAX_BULK_SELECTION = 200;

interface EarningRow {
  id: string;
  description: string;
  postedAt: string;
  campaignId: string | null;
  campaignName: string;
  videoFilename: string;
  totalViews: number;
  basePay: number;
  /** Always 0 — view bonuses are a per-campaign AGGREGATE line, not per-video. */
  bonus: number;
  /** Per-video CPM earnings — 0 when the deal has no CPM component. */
  cpm: number;
  totalEarned: number;
  computedAmount: number;
  excluded: boolean;
  tier: string | null;
  isManualOverride: boolean;
  paymentOverride: number | null;
  scheduledPostId: string | null;
  targets: {
    platform: string;
    username: string;
    viewCount: number | null;
    platformPostId: string | null;
  }[];
}

/** Per-campaign aggregate earnings line (the ONE view bonus lives here). */
interface CampaignEarningsLine {
  campaignId: string;
  campaignName: string;
  videoCount: number;
  totalViews: number;
  basePay: number;
  cpm: number;
  bonus: number;
  bonusMode: string;
  /**
   * The amount the aggregate bonus pays ABOVE the per-video rows (STACK: the
   * full bonus; REPLACE: max(0, bonus − base sum)). The chart and CSV add
   * this so their totals reconcile with summary.totalEarned.
   */
  bonusDelta: number;
  totalEarned: number;
}

/** Per-campaign projection line (display only — see lib/finances/projection.ts). */
interface ProjectionCampaignLine {
  campaignId: string;
  campaignName: string;
  basePayPerPost: number | null;
  maxPostsPerDay: number;
  maxPosts: number;
  current: number;
  projected: number;
  attainment: number | null;
  attainmentPeriods: number;
  realistic: number | null;
}

interface ProjectionPayload {
  granularity: string;
  trailingPeriodCount: number;
  byCampaign: ProjectionCampaignLine[];
  totals: {
    projected: number;
    maxPosts: number;
    realistic: number | null;
    projectedWithHistory: number;
  };
}

interface FinancesData {
  summary: {
    totalEarned: number;
    thisMonth: number;
    avgPerVideo: number;
    totalVideos: number;
  };
  earnings: EarningRow[];
  campaignEarnings: CampaignEarningsLine[];
  campaigns: { id: string; name: string }[];
  /** Present only when the request asked for a projection (view ≠ current). */
  projection?: ProjectionPayload;
}

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

const CustomTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white/95 dark:bg-[var(--background)] border border-themed rounded-xl p-3 text-sm shadow-xl">
      <p className="text-themed-muted mb-2 text-xs">{label}</p>
      {payload.map((entry: any) => (
        <div key={entry.name} className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="text-themed capitalize">{entry.name}</span>
          <span className="text-themed font-bold ml-1">${entry.value.toFixed(2)}</span>
        </div>
      ))}
    </div>
  );
};

/**
 * Projection-cone series colors — actual stays the page's emerald; the
 * trajectories use violet/amber so the estimates can never be mistaken for
 * real earnings. Fixed hexes (like the existing chart) read on both themes.
 */
const CONE_COLORS = {
  actual: "#34d399", // emerald-400 — matches the Current-lens chart
  projected: "#a78bfa", // violet-400
  realistic: "#fbbf24", // amber-400
} as const;

/**
 * Tooltip for the projection-cone chart: exact $ for each series present at
 * the hovered day. Skips the band series (its value is a [low, high] pair the
 * lines already show) and null gaps; the label is the hovered day's epoch ts.
 */
const ConeTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  const entries = payload.filter(
    (entry: any) => entry.dataKey !== "cone" && typeof entry.value === "number",
  );
  if (!entries.length) return null;
  // Guard before format(): date-fns throws on invalid dates and the label
  // can transiently be undefined while recharts mounts.
  const dayTs = typeof label === "number" && Number.isFinite(label) ? label : null;
  return (
    <div className="bg-white/95 dark:bg-[var(--background)] border border-themed rounded-xl p-3 text-sm shadow-xl">
      {dayTs !== null && (
        <p className="text-themed-muted mb-2 text-xs">
          {format(new Date(dayTs), "MMM d, yyyy")}
        </p>
      )}
      {entries.map((entry: any) => (
        <div key={entry.name} className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="text-themed">{entry.name}</span>
          <span className="text-themed font-bold ml-1">${entry.value.toFixed(2)}</span>
        </div>
      ))}
    </div>
  );
};

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

const TIME_OPTIONS: { label: string; value: TimePeriod }[] = [
  { label: "Today", value: "day" },
  { label: "This Week", value: "week" },
  { label: "This Month", value: "month" },
  { label: "This Year", value: "year" },
  { label: "All Time", value: "all" },
  { label: "Custom", value: "custom" },
];

const SORT_OPTIONS: { label: string; value: SortBy }[] = [
  { label: "Most Recent", value: "date" },
  { label: "Highest Earning", value: "earnings" },
  { label: "Most Views", value: "views" },
];

const VIEW_OPTIONS: { label: string; value: IncomeView }[] = [
  { label: "Current", value: "current" },
  { label: "Projected", value: "projected" },
  { label: "Realistic", value: "realistic" },
];

/**
 * The FULL bounds of the selected period (not "so far") — a projection is
 * forward-looking, so "This Month" projects the whole month. Computed in the
 * user's local timezone, like the page's existing range cutoffs. Returns
 * null when the period can't be bounded (custom range missing a date).
 */
function projectionBounds(
  timePeriod: TimePeriod,
  customStart: string,
  customEnd: string,
): { start: Date; end: Date } | null {
  const now = new Date();
  switch (timePeriod) {
    case "day":
      return { start: startOfDay(now), end: endOfDay(now) };
    case "week":
      return { start: startOfWeek(now), end: endOfWeek(now) };
    case "month":
      return { start: startOfMonth(now), end: endOfMonth(now) };
    case "year":
      return { start: startOfYear(now), end: endOfYear(now) };
    case "custom":
      if (!customStart || !customEnd) return null;
      return {
        start: startOfDay(new Date(customStart)),
        end: endOfDay(new Date(customEnd)),
      };
    default:
      return null; // "all" — the server projects per-campaign lifetimes
  }
}

function buildPlatformUrl(platform: string, username: string, platformPostId: string | null): string | null {
  if (!platformPostId) return null;
  if (platform === "INSTAGRAM") {
    return `https://www.instagram.com/reel/${platformPostId}/`;
  }
  if (platform === "TIKTOK") {
    return `https://www.tiktok.com/@${username}/video/${platformPostId}`;
  }
  if (platform === "YOUTUBE") {
    return `https://youtu.be/${platformPostId}`;
  }
  return null;
}

/**
 * Per-campaign PROJECTED / REALISTIC lines — the display-only counterpart of
 * BrandEarningsSummary, driven by the route's `projection` block
 * (lib/finances/projection.ts math; never feeds payouts).
 */
function ProjectionBySummary({
  view,
  projection,
}: {
  view: Exclude<IncomeView, "current">;
  projection: ProjectionPayload | undefined;
}) {
  const lines = useMemo(
    () =>
      (projection?.byCampaign ?? []).filter(
        (l) => l.projected > 0 || l.current > 0,
      ),
    [projection],
  );

  if (!projection || lines.length === 0) return null;

  return (
    <GlassCard className="p-6">
      <h2 className="text-lg font-semibold text-themed mb-1 flex items-center gap-2">
        <TrendingUp className="w-5 h-5 text-blue-400" />
        {view === "projected" ? "Projected by Campaign" : "Realistic by Campaign"}
      </h2>
      <p className="text-xs text-themed-dim mb-4">
        {view === "projected"
          ? "Projection — max posts × base pay for the selected period. Display only."
          : `Projection × your historical attainment (trailing ${projection.trailingPeriodCount} periods). Display only.`}
      </p>
      <div className="space-y-3">
        {lines.map((l) => (
          <div
            key={l.campaignId}
            className="flex items-center justify-between p-3 rounded-xl surface-secondary"
          >
            <div className="min-w-0">
              <p className="text-sm font-medium text-themed truncate">{l.campaignName}</p>
              <p className="text-xs text-themed-muted mt-0.5">
                {l.maxPosts} post{l.maxPosts === 1 ? "" : "s"} max
                {l.basePayPerPost !== null && <> × {fmtMoney(l.basePayPerPost)}</>}
              </p>
            </div>
            <div className="text-right">
              {view === "projected" ? (
                <p className="text-sm font-bold text-themed">{fmtMoney(l.projected)}</p>
              ) : l.realistic !== null ? (
                <>
                  <p className="text-sm font-bold text-themed">{fmtMoney(l.realistic)}</p>
                  <p className="text-xs text-blue-400">
                    {Math.round((l.attainment ?? 0) * 100)}% of projection historically
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-bold text-themed-dim">—</p>
                  <p className="text-xs text-themed-dim">Not enough history yet</p>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </GlassCard>
  );
}

/**
 * Per-campaign earnings summary. Consumes the route's `campaignEarnings`
 * aggregates directly — the bonus is the ONE aggregate tier per campaign
 * (lib/pay-aggregate.ts), which the client cannot derive from per-row sums.
 */
function BrandEarningsSummary({ lines }: { lines: CampaignEarningsLine[] }) {
  const brandSummaries = useMemo(
    () => lines.filter((l) => l.totalEarned > 0 || l.videoCount > 0),
    [lines],
  );

  if (brandSummaries.length === 0) return null;

  return (
    <GlassCard className="p-6">
      <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
        <DollarSign className="w-5 h-5 text-emerald-400" />
        Earnings by Campaign
      </h2>
      <div className="space-y-3">
        {brandSummaries.map((s) => (
          <div key={s.campaignId} className="flex items-center justify-between p-3 rounded-xl surface-secondary">
            <div className="min-w-0">
              <p className="text-sm font-medium text-themed truncate">{s.campaignName}</p>
              <div className="flex items-center gap-3 text-xs text-themed-muted mt-0.5">
                <span className="flex items-center gap-1">
                  <VideoIcon className="w-3 h-3" /> {s.videoCount} videos
                </span>
                <span className="flex items-center gap-1">
                  <Eye className="w-3 h-3" /> {fmtViews(s.totalViews)}
                </span>
              </div>
            </div>
            <div className="text-right">
              <p className="text-sm font-bold text-themed">{fmtMoney(s.totalEarned)}</p>
              {s.bonus > 0 && (s.bonusMode === "ADD" || s.bonus > s.basePay) && (
                <p className="text-xs text-emerald-400">
                  {s.bonusMode === "REPLACE"
                    ? `${fmtMoney(s.bonus)} bonus (replaces base)`
                    : `+${fmtMoney(s.bonus)} bonus`}
                </p>
              )}
            </div>
          </div>
        ))}
      </div>
    </GlassCard>
  );
}

export default function FinancesPage() {
  const router = useRouter();
  const toast = useToast();
  const [data, setData] = useState<FinancesData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [campaignFilter, setCampaignFilter] = useState("");
  const [showCampaignDropdown, setShowCampaignDropdown] = useState(false);
  // Default to current calendar month — matches what most users want at
  // a glance (current pay cycle) and matches the campaign-page Total
  // Earnings toggle's default in spirit. Switch via the filter dropdown.
  const [timePeriod, setTimePeriod] = useState<TimePeriod>("all");
  // Display-only income lens — "current" keeps today's behavior (and request)
  // byte-identical; "projected"/"realistic" additionally ask the API for the
  // projection block. NEVER feeds payouts.
  const [incomeView, setIncomeView] = useState<IncomeView>("current");
  const [sortBy, setSortBy] = useState<SortBy>("date");
  const [showTimeDropdown, setShowTimeDropdown] = useState(false);
  const [showSortDropdown, setShowSortDropdown] = useState(false);
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");

  // Per-post payment control modal — the EarningRow currently being edited.
  const [editingRow, setEditingRow] = useState<EarningRow | null>(null);

  // Bulk-select state — coexists with the click-total → modal flow. Each id
  // is an EarningRow.id (which can be either a PlatformPost id or a
  // UnifiedVideo id; the post-payment API handles both shapes).
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isBulkApplying, setIsBulkApplying] = useState(false);
  // True while the bulk "Set custom price" PaymentControlModal is open. We
  // reuse the same modal as the per-row click flow via its `bulkSelection`
  // prop — keeps the input UX consistent with the single-row case.
  const [bulkCustomPriceOpen, setBulkCustomPriceOpen] = useState(false);

  const fetchFinances = () => {
    const params = new URLSearchParams();
    if (campaignFilter) params.set("campaignId", campaignFilter);
    // Time window is applied SERVER-SIDE: the aggregate view bonus must be
    // re-matched on the window's summed views (lib/pay-aggregate.ts), which
    // the client can't derive from per-row data.
    if (timePeriod === "custom") {
      if (customStart) params.set("start", startOfDay(new Date(customStart)).toISOString());
      if (customEnd) params.set("end", endOfDay(new Date(customEnd)).toISOString());
    } else if (timePeriod !== "all") {
      const now = new Date();
      const cutoff =
        timePeriod === "day" ? startOfDay(now) :
        timePeriod === "week" ? startOfWeek(now) :
        timePeriod === "month" ? startOfMonth(now) :
        startOfYear(now);
      params.set("start", cutoff.toISOString());
    }
    // Projection params (additive): only when the user is on a projection
    // lens — the Current view's request stays byte-identical to before.
    if (incomeView !== "current") {
      const bounds = projectionBounds(timePeriod, customStart, customEnd);
      if (bounds) {
        params.set("projGranularity", timePeriod === "custom" ? "custom" : timePeriod);
        params.set("projStart", bounds.start.toISOString());
        params.set("projEnd", bounds.end.toISOString());
      } else if (timePeriod === "all") {
        // No bounded window — the server projects each campaign's lifetime.
        params.set("projGranularity", "all");
      }
      // custom range missing a date → no projection params; the UI shows a
      // "pick a full range" hint instead of fake numbers.
    }
    setIsLoading(true);
    fetch(`/api/finances?${params}`)
      .then((res) => {
        if (!res.ok) throw new Error("Failed to load finances");
        return res.json();
      })
      .then((d) => {
        setData(d);
      })
      .catch((err) => {
        toast.error(err.message || "Failed to load finances");
      })
      .finally(() => setIsLoading(false));
  };

  const handleRefreshViews = async () => {
    setIsRefreshing(true);
    try {
      const res = await fetch("/api/dashboard", { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Refresh failed");
      } else {
        toast.success(`Views refreshed — ${json.updated} videos synced`);
        fetchFinances();
      }
    } catch {
      toast.error("Failed to refresh views");
    } finally {
      setIsRefreshing(false);
    }
  };

  // ── Per-post payment control ────────────────────────────────────────────

  /**
   * Persist a per-post payment change (custom amount and/or ignore flag).
   * Throws on failure so the modal can surface the error inline.
   */
  const savePaymentControl = async (
    earningId: string,
    next: PaymentControlState,
  ): Promise<void> => {
    const res = await fetch("/api/finances/post-payment", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        earningId,
        ignorePayment: next.ignorePayment,
        paymentOverride: next.paymentOverride,
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: "Request failed" }));
      throw new Error(
        typeof body.error === "string" ? body.error : `HTTP ${res.status}`,
      );
    }
    toast.success("Payment updated");
    fetchFinances();
  };

  // ── Bulk-select handlers ───────────────────────────────────────────────
  //
  // The per-row checkboxes give creators a secondary affordance on top of
  // the click-total → modal flow. Bulk actions call the SAME
  // /api/finances/post-payment endpoint the modal uses (one PATCH per
  // selected row, run in parallel) so the data path is identical.

  const runBulkAction = async (
    action: FinancesBulkAction,
    amount?: number,
  ): Promise<void> => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (ids.length > MAX_BULK_SELECTION) {
      toast.error(
        `Can only update ${MAX_BULK_SELECTION} posts at a time — narrow your selection.`,
      );
      return;
    }
    setIsBulkApplying(true);
    const verb =
      action === "default"
        ? "Resetting"
        : action === "ignore"
          ? "Ignoring"
          : action === "unignore"
            ? "Un-ignoring"
            : "Setting price on";
    toast.info(`${verb} ${ids.length} post${ids.length === 1 ? "" : "s"}…`);
    try {
      const result = await applyBulkAction({ earningIds: ids, action, amount });
      if (result.failed.length === 0) {
        toast.success(
          `Updated ${result.succeeded.length} post${
            result.succeeded.length === 1 ? "" : "s"
          }`,
        );
      } else if (result.succeeded.length === 0) {
        toast.error(
          `Failed to update ${result.failed.length} post${
            result.failed.length === 1 ? "" : "s"
          }`,
        );
      } else {
        toast.error(
          `Updated ${result.succeeded.length}, but ${result.failed.length} failed`,
        );
      }
      // Keep the failed rows selected so the user can retry; drop the
      // successful ones from the selection.
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of result.succeeded) next.delete(id);
        return next;
      });
      fetchFinances();
      // Bubble up to the caller so callers awaiting completion (e.g. the
      // bulk PaymentControlModal) know whether to close.
      if (result.failed.length > 0 && result.succeeded.length === 0) {
        throw new Error(
          `Failed to update ${result.failed.length} post${result.failed.length === 1 ? "" : "s"}`,
        );
      }
    } finally {
      setIsBulkApplying(false);
    }
  };

  useEffect(() => {
    fetchFinances();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignFilter, timePeriod, customStart, customEnd, incomeView]);

  // Time filtering happens server-side (see fetchFinances) — only sort here.
  const filteredEarnings = useMemo(() => {
    if (!data?.earnings) return [];
    const sorted = [...data.earnings];
    if (sortBy === "earnings") {
      sorted.sort((a, b) => b.totalEarned - a.totalEarned);
    } else if (sortBy === "views") {
      sorted.sort((a, b) => b.totalViews - a.totalViews);
    } else {
      sorted.sort((a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime());
    }
    return sorted;
  }, [data, sortBy]);

  // Visible ids and master-checkbox tri-state — drives the header
  // checkbox and the bulk-select bar.
  const visibleIds = useMemo(
    () => filteredEarnings.map((e) => e.id),
    [filteredEarnings],
  );
  const visibleIdSet = useMemo(() => new Set(visibleIds), [visibleIds]);
  const masterCheckboxState = useMemo(
    () => getMasterCheckboxState(selectedIds, visibleIds),
    [selectedIds, visibleIds],
  );

  // Drop any selections that scrolled out of view when filters change —
  // matches user intuition that "selected" means "visibly checked." This
  // only runs when the visible set itself changes; the functional setState
  // is a no-op (returns the same reference) when nothing needs pruning so
  // React skips the re-render.
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let hasHidden = false;
      for (const id of prev) {
        if (!visibleIdSet.has(id)) {
          hasHidden = true;
          break;
        }
      }
      if (!hasHidden) return prev;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIdSet.has(id)) next.add(id);
      }
      return next;
    });
  }, [visibleIdSet]);

  // Summary for the selected window — computed SERVER-SIDE through the
  // canonical aggregate pay path (per-campaign view bonus included), which a
  // client-side row sum cannot reproduce.
  const filteredSummary = data?.summary ?? {
    totalEarned: 0,
    thisMonth: 0,
    avgPerVideo: 0,
    totalVideos: 0,
  };

  // Chart data — per-video earnings bucketed by week PLUS each campaign's
  // aggregate view bonus as its own stacked series, so the chart total
  // reconciles with summary.totalEarned (rows alone under-report whenever
  // bonuses apply — see lib/finances/earnings-report.ts for the attribution
  // choice). Built from data.earnings directly: bucket order is chronological
  // regardless of the user's table sort.
  const chartData = useMemo(
    () =>
      buildEarningsChartData(data?.earnings ?? [], data?.campaignEarnings ?? []),
    [data],
  );
  const chartHasBonus = useMemo(
    () => chartData.some((d) => d.bonus > 0),
    [chartData],
  );

  // Projection-cone chart data (Projected/Realistic lenses only) — ONE merged
  // daily array: cumulative actuals up to today, then dashed trajectories
  // anchored at today's actual total ramping LINEARLY over the remaining days
  // to the period-end Projected/Realistic totals (the projection math is
  // linear in days — lib/finances/projection-cone.ts documents the ramp
  // assumption and boundary behavior). "All Time" has no period end to ramp
  // to (an unbounded ramp is meaningless) and the one-day "Today" window
  // yields a single degenerate point — both keep the cards-only layout via
  // the ≥ 2 points render gate below.
  const conePoints = useMemo(() => {
    if (incomeView === "current" || !data?.projection) return [];
    const bounds = projectionBounds(timePeriod, customStart, customEnd);
    if (!bounds) return []; // "all" or an incomplete custom range
    return buildProjectionConeData({
      rows: data.earnings ?? [],
      lines: data.campaignEarnings ?? [],
      period: bounds,
      projectedTotal: data.projection.totals.projected,
      realisticTotal: data.projection.totals.realistic,
    });
  }, [incomeView, timePeriod, customStart, customEnd, data]);
  const coneTodayTs = useMemo(
    () => conePoints.find((p) => p.isToday)?.ts ?? null,
    [conePoints],
  );
  // Realistic series present? (False when attainment is null — the line and
  // band are omitted and the "not enough history" note shows instead.)
  const coneHasRealistic = useMemo(
    () => conePoints.some((p) => p.realistic !== null),
    [conePoints],
  );
  // Projected series present? (False for a range entirely in the past —
  // nothing is left to project, so only the actual line renders.)
  const coneHasProjection = useMemo(
    () => conePoints.some((p) => p.projected !== null),
    [conePoints],
  );

  const exportCSV = () => {
    if (!filteredEarnings.length) return;
    // Per-video rows in the user's sort order + one aggregate-bonus row per
    // campaign, so the Total Earned column sums to summary.totalEarned.
    const csv = buildEarningsCsv(filteredEarnings, data?.campaignEarnings ?? []);
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `earnings-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("CSV exported");
  };

  if (isLoading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (!data) return null;

  const selectedCampaignName = campaignFilter
    ? data.campaigns.find((c) => c.id === campaignFilter)?.name ?? "Unknown"
    : "All Campaigns";

  const selectedTimeName = timePeriod === "custom" && (customStart || customEnd)
    ? `${customStart ? format(new Date(customStart), "MMM d") : "..."} – ${customEnd ? format(new Date(customEnd), "MMM d") : "..."}`
    : TIME_OPTIONS.find((t) => t.value === timePeriod)?.label ?? "All Time";
  const selectedSortName = SORT_OPTIONS.find((s) => s.value === sortBy)?.label ?? "Most Recent";

  // ── Projection lens (display only — never feeds payouts) ────────────────
  const projection = data.projection;
  const overallAttainment =
    projection &&
    projection.totals.realistic !== null &&
    projection.totals.projectedWithHistory > 0
      ? projection.totals.realistic / projection.totals.projectedWithHistory
      : null;
  // Why the projection block may be missing on a projection lens.
  const projectionUnavailableHint =
    incomeView !== "current" && !projection
      ? timePeriod === "custom" && !(customStart && customEnd)
        ? "Pick both a start and an end date to project a custom range."
        : "Projection unavailable for this selection."
      : null;

  const stats =
    incomeView === "current"
      ? [
          { label: "Total Earned", value: fmtMoney(filteredSummary.totalEarned), icon: DollarSign, color: "text-emerald-400" },
          // The API anchors summary.thisMonth to the window's effective end —
          // for a historical custom range the card shows the window's most
          // recent month, so relabel it (see lib/finances/earnings-report.ts).
          { label: monthSummaryLabel(timePeriod, customEnd), value: fmtMoney(filteredSummary.thisMonth), icon: Calendar, color: "text-blue-500" },
          { label: "Avg per Video", value: fmtMoney(filteredSummary.avgPerVideo), icon: TrendingUp, color: "text-blue-400" },
          { label: "Total Videos", value: filteredSummary.totalVideos.toString(), icon: VideoIcon, color: "text-blue-400" },
        ]
      : incomeView === "projected"
        ? [
            { label: "Projected Earnings", value: projection ? fmtMoney(projection.totals.projected) : "—", icon: TrendingUp, color: "text-blue-400" },
            { label: "Current Earned", value: fmtMoney(filteredSummary.totalEarned), icon: DollarSign, color: "text-emerald-400" },
            { label: "Max Posts", value: projection ? projection.totals.maxPosts.toLocaleString() : "—", icon: VideoIcon, color: "text-blue-400" },
            {
              label: "Avg Base Pay / Post",
              value:
                projection && projection.totals.maxPosts > 0
                  ? fmtMoney(projection.totals.projected / projection.totals.maxPosts)
                  : "—",
              icon: DollarSign,
              color: "text-blue-400",
            },
          ]
        : [
            {
              label: "Realistic Earnings",
              value:
                projection && projection.totals.realistic !== null
                  ? fmtMoney(projection.totals.realistic)
                  : "—",
              icon: TrendingUp,
              color: "text-emerald-400",
            },
            { label: "Projected", value: projection ? fmtMoney(projection.totals.projected) : "—", icon: TrendingUp, color: "text-blue-400" },
            { label: "Current Earned", value: fmtMoney(filteredSummary.totalEarned), icon: DollarSign, color: "text-emerald-400" },
            {
              label: "Attainment",
              value: overallAttainment !== null ? `${Math.round(overallAttainment * 100)}%` : "—",
              icon: CheckSquare,
              color: "text-blue-400",
            },
          ];

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-themed">
            Finances
          </h1>
          <p className="mt-2 text-themed-muted">Track your earnings across campaigns.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={handleRefreshViews} disabled={isRefreshing}>
            <RefreshCw className={`w-4 h-4 mr-2 ${isRefreshing ? "animate-spin" : ""}`} />
            {isRefreshing ? "Refreshing..." : "Refresh Views"}
          </Button>
          <Button variant="secondary" size="sm" onClick={exportCSV}>
            <Download className="w-4 h-4 mr-2" />
            Export CSV
          </Button>
        </div>
      </div>

      {/* Projection-lens caption — clear labeling that these are estimates */}
      {incomeView !== "current" && (
        <div className="rounded-xl glass-panel border border-blue-500/20 px-4 py-2.5 text-xs text-themed-muted">
          {incomeView === "projected" ? (
            <>
              <span className="font-semibold text-blue-500">Projection</span>
              {" — max posts × base pay for the selected period (bonuses/CPM excluded). "}
            </>
          ) : (
            <>
              <span className="font-semibold text-blue-500">Realistic</span>
              {` — projection × your historical attainment over the trailing ${projection?.trailingPeriodCount ?? 3} periods. `}
            </>
          )}
          Display only — payouts always come from real posts.
          {incomeView === "realistic" &&
            projection &&
            projection.totals.realistic !== null &&
            projection.totals.projectedWithHistory < projection.totals.projected && (
              <span className="block mt-1">
                Campaigns without enough history are excluded from the
                Realistic total.
              </span>
            )}
          {projectionUnavailableHint && (
            <span className="block mt-1 text-amber-500">{projectionUnavailableHint}</span>
          )}
          {/* "All Time" stays cards-only: with no period end there is no
              date to ramp the trajectory to — an unbounded ramp would be
              meaningless. Point users at the bounded ranges instead. */}
          {timePeriod === "all" && projection && (
            <span className="block mt-1">
              The trajectory chart needs a bounded period — pick a week,
              month, year, or custom range to see the projection cone.
            </span>
          )}
        </div>
      )}

      {/* Summary Cards */}
      <div data-tutorial="earnings-summary" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((stat, i) => (
          <motion.div
            key={stat.label}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.08 }}
          >
            <GlassCard className="p-5 min-w-0">
              <div className="flex items-center gap-3 mb-3 min-w-0">
                <div className={`p-2 rounded-xl surface-secondary shrink-0 ${stat.color}`}>
                  <stat.icon className="w-4 h-4" />
                </div>
                <span className="text-xs text-themed-dim truncate">{stat.label}</span>
              </div>
              <p
                className="text-xl sm:text-2xl font-bold text-themed truncate tabular-nums"
                title={stat.value}
              >
                {stat.value}
              </p>
            </GlassCard>
          </motion.div>
        ))}
      </div>

      {/* Earnings Chart — Current lens only (kept byte-identical). The
          projection lenses get their own cumulative cone chart below. */}
      {incomeView === "current" && chartData.length > 0 && (
        <GlassCard className="p-6">
          <h2 className="text-lg font-semibold text-themed mb-4">Earnings Over Time</h2>
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="earningsGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#34d399" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="#34d399" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="bonusGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#fbbf24" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="#fbbf24" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
                <XAxis
                  dataKey="week"
                  tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `$${v}`}
                />
                <Tooltip content={<CustomTooltip />} />
                {/* Stacked: per-video earnings + the aggregate campaign
                    bonuses (own series, dated at the end of each campaign's
                    contributing window) — together they sum to
                    summary.totalEarned for the window. */}
                <Area type="monotone" stackId="earned" dataKey="earnings" stroke="#34d399" strokeWidth={2} fill="url(#earningsGrad)" dot={false} />
                {chartHasBonus && (
                  <Area type="monotone" stackId="earned" dataKey="bonus" stroke="#fbbf24" strokeWidth={2} fill="url(#bonusGrad)" dot={false} />
                )}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </GlassCard>
      )}

      {/* Projection cone — Projected/Realistic lenses. ONE merged daily
          array (lib/finances/projection-cone.ts): solid emerald = actual
          cumulative earnings up to today; dashed violet/amber = Projected /
          Realistic trajectories anchored at today's actual total, ramping
          linearly over the remaining days; the shaded band between them is
          the projection cone. BOTH trajectories render on either lens — the
          cone is unreadable with one edge missing — and the badge labels the
          active lens. Display only, like every projection number. */}
      {incomeView !== "current" && projection && conePoints.length >= 2 && (
        <GlassCard className="p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
              <TrendingUp className="w-5 h-5 text-blue-400" />
              Earnings Trajectory
            </h2>
            <Badge variant="default">
              {incomeView === "projected" ? "Projected lens" : "Realistic lens"}
            </Badge>
          </div>
          <p className="text-xs text-themed-dim mb-3">
            {coneHasProjection
              ? "Solid line — actual cumulative earnings this period. Dashed lines ramp evenly from today's total to the period-end projections. Display only."
              : "This range is entirely in the past — showing actual cumulative earnings only; there are no remaining days to project."}
          </p>
          {/* Legend — custom markers so the dashed trajectories and the
              gradient band read exactly like their chart counterparts. */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-3 text-xs text-themed-muted">
            <span className="flex items-center gap-1.5">
              <span
                className="inline-block w-4 border-t-2"
                style={{ borderColor: CONE_COLORS.actual }}
              />
              Actual
            </span>
            {coneHasProjection && (
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block w-4 border-t-2 border-dashed"
                  style={{ borderColor: CONE_COLORS.projected }}
                />
                Projected
              </span>
            )}
            {coneHasRealistic && (
              <>
                <span className="flex items-center gap-1.5">
                  <span
                    className="inline-block w-4 border-t-2 border-dashed"
                    style={{ borderColor: CONE_COLORS.realistic }}
                  />
                  Realistic
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-3 h-3 rounded-[3px] bg-gradient-to-b from-violet-400/40 to-amber-400/25" />
                  Projection range
                </span>
              </>
            )}
          </div>
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={conePoints}
                margin={{ top: 12, right: 8, left: -12, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="coneActualGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={CONE_COLORS.actual} stopOpacity={0.35} />
                    <stop offset="95%" stopColor={CONE_COLORS.actual} stopOpacity={0} />
                  </linearGradient>
                  {/* Cone band: violet (projected, top edge) fading into
                      amber (realistic, bottom edge) — soft on both themes. */}
                  <linearGradient id="coneBandGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={CONE_COLORS.projected} stopOpacity={0.28} />
                    <stop offset="100%" stopColor={CONE_COLORS.realistic} stopOpacity={0.12} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
                <XAxis
                  dataKey="ts"
                  type="number"
                  scale="time"
                  domain={["dataMin", "dataMax"]}
                  tickFormatter={(ts: number) => format(new Date(ts), "MMM d")}
                  tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={32}
                />
                <YAxis
                  tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `$${v}`}
                />
                <Tooltip content={<ConeTooltip />} />
                {/* The cone itself: a [realistic, projected] range area. */}
                {coneHasRealistic && (
                  <Area
                    type="linear"
                    dataKey="cone"
                    name="Range"
                    stroke="none"
                    fill="url(#coneBandGrad)"
                    activeDot={false}
                    dot={false}
                  />
                )}
                <Area
                  type="monotone"
                  dataKey="actual"
                  name="Actual"
                  stroke={CONE_COLORS.actual}
                  strokeWidth={2}
                  fill="url(#coneActualGrad)"
                  dot={false}
                />
                {coneHasProjection && (
                  <Line
                    type="linear"
                    dataKey="projected"
                    name="Projected"
                    stroke={CONE_COLORS.projected}
                    strokeWidth={2}
                    strokeDasharray="6 4"
                    dot={false}
                  />
                )}
                {coneHasRealistic && (
                  <Line
                    type="linear"
                    dataKey="realistic"
                    name="Realistic"
                    stroke={CONE_COLORS.realistic}
                    strokeWidth={2}
                    strokeDasharray="6 4"
                    dot={false}
                  />
                )}
                {coneTodayTs !== null && (
                  <ReferenceLine
                    x={coneTodayTs}
                    stroke="var(--glass-text-muted)"
                    strokeDasharray="2 4"
                    label={{
                      value: "Today",
                      position: "insideTopLeft",
                      fill: "var(--glass-text-muted)",
                      fontSize: 10,
                    }}
                  />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          {/* Honest-null note: attainment unavailable → no Realistic edge,
              and we say so instead of faking one. */}
          {!coneHasRealistic && coneHasProjection && (
            <p className="text-xs text-amber-500 mt-2">
              Realistic line omitted — not enough history yet to compute
              attainment.
            </p>
          )}
        </GlassCard>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        {/* Campaign filter */}
        <div className="relative">
          <button
            onClick={() => { setShowCampaignDropdown(!showCampaignDropdown); setShowTimeDropdown(false); setShowSortDropdown(false); }}
            className="flex items-center gap-2 px-4 py-2 rounded-xl glass-panel text-sm text-themed hover:border-blue-600/30 transition-colors"
          >
            {selectedCampaignName}
            <ChevronDown className="w-3.5 h-3.5 text-themed-dim" />
          </button>
          {showCampaignDropdown && (
            <div className="absolute top-full left-0 mt-1 w-56 rounded-xl bg-[var(--surface)] border border-themed shadow-xl z-20 overflow-hidden">
              <button
                onClick={() => { setCampaignFilter(""); setShowCampaignDropdown(false); }}
                className={`w-full text-left px-4 py-2.5 text-sm transition-colors ${
                  !campaignFilter ? "bg-blue-600/10 text-blue-500" : "text-themed hover:bg-black/5 dark:hover:bg-white/5"
                }`}
              >
                All Campaigns
              </button>
              {data.campaigns.map((c) => (
                <button
                  key={c.id}
                  onClick={() => { setCampaignFilter(c.id); setShowCampaignDropdown(false); }}
                  className={`w-full text-left px-4 py-2.5 text-sm transition-colors ${
                    campaignFilter === c.id ? "bg-blue-600/10 text-blue-500" : "text-themed hover:bg-black/5 dark:hover:bg-white/5"
                  }`}
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Time period filter */}
        <div className="relative">
          <button
            onClick={() => { setShowTimeDropdown(!showTimeDropdown); setShowCampaignDropdown(false); setShowSortDropdown(false); }}
            className="flex items-center gap-2 px-4 py-2 rounded-xl glass-panel text-sm text-themed hover:border-blue-600/30 transition-colors"
          >
            <Calendar className="w-3.5 h-3.5 text-themed-dim" />
            {selectedTimeName}
            <ChevronDown className="w-3.5 h-3.5 text-themed-dim" />
          </button>
          {showTimeDropdown && (
            <div className="absolute top-full left-0 mt-1 w-44 rounded-xl bg-[var(--surface)] border border-themed shadow-xl z-20 overflow-hidden">
              {TIME_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  onClick={() => { setTimePeriod(opt.value); setShowTimeDropdown(false); }}
                  className={`w-full text-left px-4 py-2.5 text-sm transition-colors ${
                    timePeriod === opt.value ? "bg-blue-600/10 text-blue-500" : "text-themed hover:bg-black/5 dark:hover:bg-white/5"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Income view — Current | Projected | Realistic (display only) */}
        <div
          role="group"
          aria-label="Income view"
          className="flex items-center rounded-xl glass-panel p-1"
        >
          {VIEW_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              onClick={() => setIncomeView(opt.value)}
              aria-pressed={incomeView === opt.value}
              title={
                opt.value === "current"
                  ? "Actual earnings — exactly today's numbers"
                  : opt.value === "projected"
                    ? "Max posts × base pay for the selected period (display only)"
                    : "Projection × your historical attainment (display only)"
              }
              className={`px-3 py-1.5 rounded-lg text-sm transition-colors ${
                incomeView === opt.value
                  ? "bg-blue-600/15 text-blue-500 font-medium"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* Custom date range pickers */}
        {timePeriod === "custom" && (
          <div className="flex items-center gap-2">
            <DateTimePicker
              value={customStart}
              onChange={setCustomStart}
              max={customEnd || undefined}
              placeholder="Start date"
              size="sm"
              dateOnly
              allowPast
            />
            <span className="text-themed-dim text-sm">to</span>
            <DateTimePicker
              value={customEnd}
              onChange={setCustomEnd}
              min={customStart || undefined}
              placeholder="End date"
              size="sm"
              dateOnly
              allowPast
            />
          </div>
        )}

        {/* Sort */}
        <div className="relative">
          <button
            onClick={() => { setShowSortDropdown(!showSortDropdown); setShowCampaignDropdown(false); setShowTimeDropdown(false); }}
            className="flex items-center gap-2 px-4 py-2 rounded-xl glass-panel text-sm text-themed hover:border-blue-600/30 transition-colors"
          >
            <ArrowUpDown className="w-3.5 h-3.5 text-themed-dim" />
            {selectedSortName}
            <ChevronDown className="w-3.5 h-3.5 text-themed-dim" />
          </button>
          {showSortDropdown && (
            <div className="absolute top-full left-0 mt-1 w-48 rounded-xl bg-[var(--surface)] border border-themed shadow-xl z-20 overflow-hidden">
              {SORT_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  onClick={() => { setSortBy(opt.value); setShowSortDropdown(false); }}
                  className={`w-full text-left px-4 py-2.5 text-sm transition-colors ${
                    sortBy === opt.value ? "bg-blue-600/10 text-blue-500" : "text-themed hover:bg-black/5 dark:hover:bg-white/5"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

      </div>

      {/* Brand Campaign Summary — swaps to the projection lines on the
          Projected/Realistic lenses (same campaigns, display-only math). */}
      {incomeView === "current" ? (
        <BrandEarningsSummary lines={data.campaignEarnings ?? []} />
      ) : (
        <ProjectionBySummary view={incomeView} projection={projection} />
      )}

      {/* Bulk-select summary bar — shows whenever ≥1 row is selected */}
      {selectedIds.size > 0 && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          className="sticky top-2 z-30 flex flex-wrap items-center justify-between gap-3 rounded-xl glass-panel border border-blue-500/30 px-4 py-2.5 shadow-lg"
          role="region"
          aria-label="Bulk selection actions"
        >
          <div className="flex items-center gap-2 text-sm text-themed">
            <CheckSquare className="w-4 h-4 text-blue-500" />
            <span className="font-semibold">{selectedIds.size}</span>
            <span className="text-themed-muted">
              payment{selectedIds.size === 1 ? "" : "s"} selected
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              onClick={() => runBulkAction("default")}
              disabled={isBulkApplying}
              isLoading={isBulkApplying}
              title="Reset selected payments to the campaign-computed amount and clear any custom override"
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
              Use default pay
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setBulkCustomPriceOpen(true)}
              disabled={isBulkApplying}
              title="Set the same custom dollar amount for every selected payment"
            >
              <Pencil className="w-3.5 h-3.5 mr-1.5" />
              Set custom price
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => runBulkAction("ignore")}
              disabled={isBulkApplying}
              title="Exclude selected payments from earnings totals"
            >
              <EyeOff className="w-3.5 h-3.5 mr-1.5" />
              Ignore
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => runBulkAction("unignore")}
              disabled={isBulkApplying}
              title="Re-include selected payments in earnings totals"
            >
              Un-ignore
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSelectedIds(clearSelection())}
              disabled={isBulkApplying}
            >
              <X className="w-3.5 h-3.5 mr-1.5" />
              Clear
            </Button>
          </div>
        </motion.div>
      )}

      {/* Earnings Table */}
      <div data-tutorial="earnings-table">
      {filteredEarnings.length === 0 ? (
        <GlassCard className="p-12 text-center">
          <DollarSign className="w-12 h-12 mx-auto mb-4 text-themed-dim" />
          <p className="text-lg text-themed-dim">No earnings yet.</p>
          <p className="text-sm text-themed-dim mt-1">Videos posted on accounts linked to campaigns with payment settings will show here.</p>
        </GlassCard>
      ) : (
        <GlassCard className="overflow-hidden">
          <div className="px-4 pt-3 pb-1 text-xs text-themed-dim">
            Tip: click a post&apos;s payment amount to set a custom amount or
            ignore it. Use the checkboxes to apply changes to several posts
            at once.
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-themed">
                  <th className="text-center px-3 py-3 w-10">
                    <input
                      type="checkbox"
                      aria-label="Select all visible payments"
                      checked={masterCheckboxState === "all"}
                      ref={(el) => {
                        if (el) el.indeterminate = masterCheckboxState === "some";
                      }}
                      onChange={(ev) => {
                        ev.stopPropagation();
                        if (ev.target.checked) {
                          const cap = visibleIds.slice(0, MAX_BULK_SELECTION);
                          if (visibleIds.length > MAX_BULK_SELECTION) {
                            toast.error(
                              `Max ${MAX_BULK_SELECTION} at a time — selected first ${MAX_BULK_SELECTION}`,
                            );
                          }
                          setSelectedIds((prev) => {
                            const merged = selectAll(prev, cap);
                            // selectAll preserves out-of-view selections, so
                            // the merged set can exceed the cap when prior
                            // selections aren't in the current window. Clamp
                            // the merged total so a later bulk action can't be
                            // rejected wholesale by the MAX_BULK_SELECTION guard.
                            return merged.size > MAX_BULK_SELECTION
                              ? new Set(
                                  Array.from(merged).slice(0, MAX_BULK_SELECTION),
                                )
                              : merged;
                          });
                        } else {
                          setSelectedIds((prev) => deselectAll(prev, visibleIds));
                        }
                      }}
                      onClick={(ev) => ev.stopPropagation()}
                      className="w-3.5 h-3.5 rounded border-themed accent-blue-600 cursor-pointer"
                    />
                  </th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Date</th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Video</th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Campaign</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Views</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Base</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Tier / Bonus</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Payment</th>
                  <th className="text-center px-4 py-3 text-xs text-themed-dim font-medium">Links</th>
                </tr>
              </thead>
              <tbody>
                {filteredEarnings.map((e, i) => {
                  const isOverride = e.isManualOverride;
                  const isIgnored = e.excluded;
                  const isSelected = selectedIds.has(e.id);
                  return (
                  <motion.tr
                    key={e.id}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: i * 0.02 }}
                    onClick={() => {
                      router.push(`/posts/${e.scheduledPostId ?? e.id}`);
                    }}
                    className={`border-b border-themed last:border-0 hover:bg-black/3 dark:hover:bg-white/3 transition-all cursor-pointer ${isIgnored ? "opacity-50" : ""} ${isSelected ? "bg-blue-500/5" : ""}`}
                  >
                    <td className="px-3 py-3 text-center">
                      <input
                        type="checkbox"
                        aria-label={`Select payment for ${e.description}`}
                        checked={isSelected}
                        onChange={(ev) => {
                          ev.stopPropagation();
                          setSelectedIds((prev) => {
                            // Enforce the same cap as the master checkbox
                            // and bulk-action handler — never grow past
                            // MAX_BULK_SELECTION when adding.
                            if (!prev.has(e.id) && prev.size >= MAX_BULK_SELECTION) {
                              toast.error(
                                `Max ${MAX_BULK_SELECTION} at a time`,
                              );
                              return prev;
                            }
                            return toggleSelection(prev, e.id);
                          });
                        }}
                        onClick={(ev) => ev.stopPropagation()}
                        className="w-3.5 h-3.5 rounded border-themed accent-blue-600 cursor-pointer"
                      />
                    </td>
                    <td className={`px-4 py-3 text-themed-muted whitespace-nowrap ${isIgnored ? "line-through" : ""}`}>
                      {format(new Date(e.postedAt), "MMM d, yyyy")}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <VideoIcon className="w-3.5 h-3.5 text-blue-500/70 shrink-0" />
                        <span className={`text-themed truncate max-w-[180px] hover:text-blue-500 transition-colors ${isIgnored ? "line-through" : ""}`}>{e.description}</span>
                        {isOverride && !isIgnored && (
                          <Badge variant="default" className="!py-0 !px-1.5 text-[10px]">
                            Custom
                          </Badge>
                        )}
                        {isIgnored && (
                          <Badge variant="warning" className="!py-0 !px-1.5 text-[10px]">
                            Ignored
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className={`px-4 py-3 text-themed-muted ${isIgnored ? "line-through" : ""}`}>{e.campaignName}</td>
                    <td className="px-4 py-3 text-right text-themed">
                      <span className="flex items-center justify-end gap-1">
                        <Eye className="w-3 h-3 text-themed-dim" />
                        {fmtViews(e.totalViews)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right text-themed-muted">
                      {isOverride ? <span className="text-themed-dim">—</span> : fmtMoney(e.basePay)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {isOverride ? (
                        <span className="text-themed-dim">Custom</span>
                      ) : e.bonus > 0 ? (
                        <span className="text-emerald-400">
                          {fmtMoney(e.bonus)}
                          {e.tier && <span className="text-xs text-themed-dim ml-1">({e.tier})</span>}
                        </span>
                      ) : (
                        <span className="text-themed-dim">—</span>
                      )}
                    </td>
                    {/* Clickable payment amount → opens PaymentControlModal */}
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setEditingRow(e);
                        }}
                        title="Click to set a custom amount or ignore this post"
                        aria-label={`Edit payment for ${e.description}`}
                        className={`group inline-flex items-center gap-1.5 rounded-lg px-2 py-1 -mr-2 font-semibold transition-colors ${
                          isIgnored
                            ? "text-themed-dim hover:bg-amber-500/10"
                            : "text-themed hover:bg-emerald-500/10 hover:text-emerald-500"
                        }`}
                      >
                        <span className={isIgnored ? "line-through" : ""}>
                          {fmtMoney(e.totalEarned)}
                        </span>
                        <Pencil className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity text-themed-dim" />
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-center gap-1.5">
                        {e.targets.map((t, idx) => {
                          const url = buildPlatformUrl(t.platform, t.username, t.platformPostId);
                          if (!url) return null;
                          return (
                            <a
                              key={idx}
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(ev) => ev.stopPropagation()}
                              className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs surface-secondary hover:bg-black/10 dark:hover:bg-white/10 transition-colors text-themed-muted hover:text-themed"
                              title={`${t.platform} — @${t.username} (${fmtViews(t.viewCount ?? 0)} views)`}
                            >
                              {t.platform === "INSTAGRAM" ? (
                                <Instagram className="w-3 h-3" />
                              ) : t.platform === "YOUTUBE" ? (
                                <Youtube className="w-3 h-3 text-red-500" />
                              ) : (
                                <TikTokIcon className="w-3 h-3" />
                              )}
                              <span>{fmtViews(t.viewCount ?? 0)}</span>
                            </a>
                          );
                        })}
                      </div>
                    </td>
                  </motion.tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </GlassCard>
      )}
      </div>

      {/* Per-post payment control modal */}
      <AnimatePresence>
        {editingRow && (
          <PaymentControlModal
            key={editingRow.id}
            postLabel={editingRow.description}
            computedAmount={editingRow.computedAmount}
            current={{
              ignorePayment: editingRow.excluded,
              paymentOverride: editingRow.paymentOverride,
            }}
            onSave={(next) => savePaymentControl(editingRow.id, next)}
            onClose={() => setEditingRow(null)}
          />
        )}
      </AnimatePresence>

      {/* Bulk "Set custom price" modal — reuses the per-row component via
          the bulkSelection prop so the input UX stays identical. */}
      <AnimatePresence>
        {bulkCustomPriceOpen && selectedIds.size > 0 && (
          <PaymentControlModal
            key={`bulk-${selectedIds.size}`}
            postLabel=""
            computedAmount={0}
            current={{ ignorePayment: false, paymentOverride: null }}
            bulkSelection={Array.from(selectedIds)}
            onBulkSave={async (amount, ids) => {
              await runBulkAction("setCustomPrice", amount);
              // runBulkAction already toasts + refreshes. Hand back control
              // to the modal so it can close cleanly. Suppress unused var.
              void ids;
            }}
            onSave={async () => {
              /* unreachable — bulkSelection routes saves through onBulkSave */
            }}
            onClose={() => setBulkCustomPriceOpen(false)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
