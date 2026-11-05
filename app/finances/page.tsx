"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/shadcn/card";
import {
  CampaignPayEditor,
  type CampaignPayInfo,
} from "@/components/finances/CampaignPayEditor";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { MeaningIcon } from "@/components/ui/MeaningIcon";
import { VideoLinks } from "@/components/ui/VideoLinks";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import {
  PaymentControlModal,
  type PaymentControlState,
} from "@/components/finances/PaymentControlModal";
import {
  toggleSelection,
  nextSelectionForMasterToggle,
  clearSelection,
  getMasterCheckboxState,
  partitionBulkTargetsByBrandLock,
  type FinancesBulkAction,
} from "@/lib/finances/selection";
import { applyBulkAction } from "@/lib/finances/bulk-apply";
import { formatViewCount, formatCompactCount } from "@/lib/format-views";
import {
  buildEarningsChartData,
  buildEarningsCsv,
  buildUnifiedChartData,
} from "@/lib/finances/earnings-report";
import { UnifiedEarningsChart } from "@/components/finances/UnifiedEarningsChart";
import { EarningsCalendar } from "@/components/finances/EarningsCalendar";
import { ChartEmpty } from "@/app/community/dashboard/charts/chart-kit";
import { motion, AnimatePresence } from "framer-motion";
import {
  AreaChart,
  Area,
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
  Info,
  Youtube,
  Pencil,
  CheckSquare,
  EyeOff,
  RotateCcw,
  X,
  Wallet,
} from "lucide-react";
// Aliased: `Tooltip` is already taken in this file by recharts' chart tooltip.
import {
  Tooltip as HoverTip,
  TooltipContent as HoverTipContent,
  TooltipProvider as HoverTipProvider,
  TooltipTrigger as HoverTipTrigger,
} from "@/components/shadcn/tooltip";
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
import { formatHandle } from "@/lib/platform-display";
import { ExpensesCard, type ExpenseItem } from "@/components/finances/ExpensesCard";
import {
  periodWindow,
  profitOf,
  toCents,
  totalExpenses,
} from "@/lib/finances/expenses";
import { todayLocalISODate } from "@/lib/date-only";

type TimePeriod = "day" | "week" | "month" | "year" | "all" | "custom";
type SortBy = "date" | "earnings" | "views";
/**
 * Display-only income lens. Both views render the SAME unified chart —
 * the lens only decides which series is highlighted and whether the headline
 * totals/per-campaign lines show actuals or the server-computed projection
 * (lib/finances/projection.ts) — it never feeds payouts or pay cycles.
 */
type IncomeView = "current" | "projected";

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
  /** "BRAND" = the brand set this amount (read-only to the creator); "SELF" /
   *  null = the creator's own, freely editable. */
  overrideSource: string | null;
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
}

/** One chart bucket of the server-computed projected series. */
interface ProjectionBucket {
  start: string;
  end: string;
  projected: number;
}

interface ProjectionPayload {
  granularity: string;
  byCampaign: ProjectionCampaignLine[];
  /** Weekly buckets tiling the bounded period — empty for "All Time". */
  buckets: ProjectionBucket[];
  totals: {
    projected: number;
    maxPosts: number;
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

export const CustomTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-[var(--surface)] border border-themed rounded-xl p-3 text-sm shadow-xl">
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

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function fmtViews(n: number): string {
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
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

/** The projection formula as the creator reads it. A MONTH is a flat 30 days
 *  (lib/finances/projection.ts); every other window counts its days. */
function projectionFormula(period: string | undefined): string {
  return period === "month"
    ? "Base pay × daily target × 30 days"
    : "Max posts × base pay for the selected period";
}

/**
 * Per-campaign PROJECTED lines — the display-only counterpart of
 * BrandEarningsSummary, driven by the route's `projection` block
 * (lib/finances/projection.ts math; never feeds payouts).
 */
function ProjectionBySummary({
  projection,
}: {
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
    <Card className="p-5">
      <h2 className="text-lg font-semibold text-themed mb-1 flex items-center gap-2">
        <MeaningIcon meaning="performance" icon={TrendingUp} className="w-5 h-5" />
        Projected by UGC Deal
      </h2>
      <p className="text-xs text-themed-dim mb-4">
        Projection: {projectionFormula(projection.granularity)}. Display only.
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
              <p className="text-sm font-bold text-themed">{fmtMoney(l.projected)}</p>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

/**
 * Per-campaign earnings summary. Consumes the route's `campaignEarnings`
 * aggregates directly — the bonus is the ONE aggregate tier per campaign
 * (lib/pay-aggregate.ts), which the client cannot derive from per-row sums.
 *
 * Each row also exposes the campaign's pay structure inline (base $/video +
 * view bonuses) with an Edit affordance — CampaignPayEditor PATCHes the
 * existing /api/campaigns/[id] pay API. Brand-linked campaigns show a
 * read-only "Set by <brand>" note instead.
 */
function BrandEarningsSummary({
  lines,
  payInfo,
  onPaySaved,
  expenseCentsByCampaign,
}: {
  lines: CampaignEarningsLine[];
  payInfo: Record<string, CampaignPayInfo>;
  onPaySaved: () => void;
  /** The selected period's deal-linked expenses (lib/finances/expenses.ts). */
  expenseCentsByCampaign: Record<string, number>;
}) {
  const brandSummaries = useMemo(
    () => lines.filter((l) => l.totalEarned > 0 || l.videoCount > 0),
    [lines],
  );

  if (brandSummaries.length === 0) return null;

  return (
    <Card className="p-5">
      <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
        <MeaningIcon meaning="money" icon={DollarSign} className="w-5 h-5" />
        Earnings by UGC Deal
      </h2>
      <div className="space-y-3">
        {brandSummaries.map((s) => (
          <div key={s.campaignId} className="p-3 rounded-xl surface-secondary">
            <div className="flex items-center justify-between">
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
                  <p className="text-xs text-[var(--color-success)]">
                    {s.bonusMode === "REPLACE"
                      ? `${fmtMoney(s.bonus)} bonus (replaces base)`
                      : `+${fmtMoney(s.bonus)} bonus`}
                  </p>
                )}
              </div>
            </div>
            {(expenseCentsByCampaign[s.campaignId] ?? 0) > 0 && (() => {
              const cost = expenseCentsByCampaign[s.campaignId];
              const p = profitOf(toCents(s.totalEarned), cost);
              return (
                <div
                  className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-[var(--hairline)] pt-2 text-xs text-themed-muted"
                  data-testid="deal-profit"
                >
                  <span>Expenses {fmtMoney(cost / 100)}</span>
                  <span className="tabular-nums">
                    Profit{" "}
                    <span className={`font-semibold ${p.profitCents < 0 ? "text-[var(--color-danger)]" : "text-themed"}`}>
                      {fmtMoney(p.profitCents / 100)}
                    </span>
                  </span>
                </div>
              );
            })()}
            {payInfo[s.campaignId] && (
              <CampaignPayEditor
                info={payInfo[s.campaignId]}
                onSaved={onPaySaved}
              />
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}

/** Summary-row columns by card count: no card ever sits alone on a row. */
const SUMMARY_COLS: Record<number, string> = {
  1: "",
  2: "sm:grid-cols-2",
  3: "sm:grid-cols-3",
  4: "sm:grid-cols-2 lg:grid-cols-4",
};

export default function FinancesPage() {
  const router = useRouter();
  const toast = useToast();
  const [data, setData] = useState<FinancesData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // THREE states, never two. A failed read used to fall through to
  // `if (!data) return null` — a completely blank content area with no
  // heading, no error and no retry, which reads as "you have no earnings"
  // to a creator whose money is right there in the database.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [campaignFilter, setCampaignFilter] = useState("");
  const [showCampaignDropdown, setShowCampaignDropdown] = useState(false);
  // Default to current calendar month — matches what most users want at
  // a glance (current pay cycle) and matches the campaign-page Total
  // Earnings toggle's default in spirit. Switch via the filter dropdown.
  const [timePeriod, setTimePeriod] = useState<TimePeriod>("all");
  // Display-only income lens — decides which chart series is highlighted and
  // whether the headline totals show actuals or the projection. Switching is
  // purely client-side (the projection block is always requested), so the
  // chart can animate the swap without a refetch. NEVER feeds payouts.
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

  // The creator's own expenses (display only — profit = earnings − expenses).
  // `null` until loaded or when hidden (a leader viewing as a member).
  const [expenses, setExpenses] = useState<ExpenseItem[] | null>(null);
  const fetchExpenses = useCallback(() => {
    fetch("/api/finances/expenses")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error())))
      .then((d: { expenses: ExpenseItem[]; private?: boolean }) =>
        setExpenses(d.private ? null : d.expenses),
      )
      .catch(() => toast.error("We couldn't load your expenses."));
  }, [toast]);
  useEffect(() => {
    fetchExpenses();
  }, [fetchExpenses]);

  /**
   * Bumped only when the page's data CHANGED (views refreshed, a payment or
   * pay edit, a bulk action), never on a Time-period or deal switch: the
   * calendar reads its own month and deal, so those must not drop its cache
   * and re-read it (review F4, 2026-10-20).
   */
  const [calendarRevision, setCalendarRevision] = useState(0);
  /**
   * The selection a payload answers. `data` belongs to `dataKey`; while it
   * differs from the live selection (a switch in flight, or one that failed)
   * no figure from `data` is shown under the new label (review, 2026-10-20).
   */
  const selectionKey = [campaignFilter, timePeriod, customStart, customEnd].join("|");
  const [dataKey, setDataKey] = useState<string | null>(null);
  /** The selection whose last read FAILED (null = none). Only then "unavailable". */
  const [failedKey, setFailedKey] = useState<string | null>(null);
  /** Only the latest page read may write `data` or clear `isLoading`. */
  const latestRead = useRef(0);
  /**
   * The LIVE selection. A mutation handler awaiting its request was built in
   * an older render: its refetch must read the selection now on screen, not
   * the one it closed over, or it supersedes the newer read and lands the old
   * selection's payload as a false "couldn't load" (review N1, 2026-10-20).
   */
  const live = useRef({ campaignFilter, timePeriod, customStart, customEnd, selectionKey });
  // In a layout effect, not the render body: a render that never commits
  // must not move the ref (review F3). It still lands before any handler.
  useLayoutEffect(() => {
    live.current = { campaignFilter, timePeriod, customStart, customEnd, selectionKey };
  });
  const fetchFinances = ({ mutated = false }: { mutated?: boolean } = {}) => {
    // The data changed when the caller's mutation succeeded, not when this
    // refetch does: the calendar re-reads even if the page read fails.
    if (mutated) setCalendarRevision((n) => n + 1);
    const seq = ++latestRead.current;
    const { campaignFilter, timePeriod, customStart, customEnd, selectionKey: key } = live.current;
    // A reply for a selection no longer on screen writes nothing.
    const current = () => seq === latestRead.current && key === live.current.selectionKey;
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
    // Projection params (additive): ALWAYS requested — the unified chart
    // renders the projected line (dimmed) on the Current view too, and the
    // Current|Projected toggle swaps highlights without refetching.
    {
      const bounds = projectionBounds(timePeriod, customStart, customEnd);
      if (bounds) {
        params.set("projGranularity", timePeriod === "custom" ? "custom" : timePeriod);
        params.set("projStart", bounds.start.toISOString());
        params.set("projEnd", bounds.end.toISOString());
      } else if (timePeriod === "all") {
        // No bounded window — the server projects each campaign's lifetime
        // (totals only; no chart buckets without a period bound).
        params.set("projGranularity", "all");
      }
      // custom range missing a date → no projection params; the UI shows a
      // "pick a full range" hint instead of fake numbers.
    }
    setIsLoading(true);
    fetch(`/api/finances?${params}`)
      .then((res) => {
        if (!res.ok) throw new Error("We couldn't load your earnings.");
        return res.json();
      })
      .then((d) => {
        if (!current()) return;
        setData(d);
        setDataKey(key);
        setFailedKey(null);
        setLoadError(null);
      })
      .catch((err) => {
        if (!current()) return;
        const message = err?.message || "We couldn't load your earnings.";
        setFailedKey(key);
        setLoadError(message);
        // The toast is what a REFRESH failure has to lean on: the inline
        // error below only renders when there is nothing to show.
        toast.error(message);
      })
      .finally(() => {
        if (seq === latestRead.current) setIsLoading(false);
      });
  };

  // ── Per-campaign pay structure (inline editing) ────────────────────────
  //
  // The finances payload only carries earnings aggregates; the pay structure
  // (base $/video, view bonuses, brand ownership) comes from the campaigns
  // list. Keyed by campaign id for the "Earnings by Campaign" rows.
  const [payInfoByCampaign, setPayInfoByCampaign] = useState<
    Record<string, CampaignPayInfo>
  >({});

  const fetchCampaignPayInfo = useCallback(() => {
    fetch("/api/campaigns")
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => {
        if (!Array.isArray(rows)) return;
        const next: Record<string, CampaignPayInfo> = {};
        for (const c of rows) {
          if (!c || typeof c.id !== "string") continue;
          // cpmRate is a Prisma Decimal (serialized as a string) — Number()
          // both shapes; paymentPerVideo is already a plain number/null.
          const cpmRate = c.cpmRate == null ? null : Number(c.cpmRate);
          next[c.id] = {
            id: c.id,
            paymentPerVideo:
              typeof c.paymentPerVideo === "number" ? c.paymentPerVideo : null,
            basePayMinViews:
              typeof c.basePayMinViews === "number" ? c.basePayMinViews : 0,
            viewBonuses: Array.isArray(c.viewBonuses) ? c.viewBonuses : [],
            viewBonusMode: c.viewBonusMode === "ADD" ? "ADD" : "REPLACE",
            cpmRate,
            cpmViewUnit: typeof c.cpmViewUnit === "number" ? c.cpmViewUnit : 1000,
            cpmCapViews: c.cpmCapViews == null ? null : Number(c.cpmCapViews),
            cpmTiers: Array.isArray(c.cpmTiers) ? c.cpmTiers : null,
            cpmMinViews: c.cpmMinViews == null ? null : Number(c.cpmMinViews),
            // Advanced CPM shape. Normalize to the same defaults the DB
            // columns carry so an older row missing the field still renders
            // the lane the engine will actually apply.
            cpmMode: c.cpmMode === "REPLACE" ? "REPLACE" : "ADD",
            tierEvaluationMode:
              c.tierEvaluationMode === "COMBINED_BRACKETED"
                ? "COMBINED_BRACKETED"
                : c.tierEvaluationMode === "COMBINED_FLAT"
                  ? "COMBINED_FLAT"
                  : "PER_VIDEO",
            viewAggregationMode:
              c.viewAggregationMode === "COMBINED" ? "COMBINED" : "HIGHEST",
            viewFreezeDays: c.viewFreezeDays == null ? null : Number(c.viewFreezeDays),
            retainerEnabled: c.retainerEnabled === true,
            retainerAmount: c.retainerAmount == null ? null : Number(c.retainerAmount),
            flatRateEnabled: c.flatRateEnabled === true,
            flatRateAmount: c.flatRateAmount == null ? null : Number(c.flatRateAmount),
            brandName: c.brandId ? (c.brand?.brandName ?? "brand") : null,
          };
        }
        setPayInfoByCampaign(next);
      })
      .catch(() => {
        // Non-fatal: the earnings rows still render, just without the
        // inline pay editor.
      });
  }, []);

  useEffect(() => {
    fetchCampaignPayInfo();
  }, [fetchCampaignPayInfo]);

  const handleRefreshViews = async () => {
    setIsRefreshing(true);
    try {
      const res = await fetch("/api/dashboard", { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Refresh failed");
      } else {
        toast.success(`Views refreshed: ${json.updated} videos synced`);
        fetchFinances({ mutated: true });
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
    // The deal this row is paid under (its best copy's deal). For a
    // cross-platform group the server writes ONLY that deal's copies; without
    // it a group spanning two deals is refused with a 409.
    campaignId?: string | null,
  ): Promise<void> => {
    const res = await fetch("/api/finances/post-payment", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        earningId,
        ...(campaignId ? { campaignId } : {}),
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
    fetchFinances({ mutated: true });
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
    // MONEY-SAFETY (F6): drop rows a BRAND set the payout on from every bulk
    // verb except un-exclude (those would erase/overwrite the brand amount and
    // the server 403s them per row → confusing partial failure). The server 403
    // stays the authoritative gate; this only keeps the batch clean.
    const brandLockedIds = new Set(
      (data?.earnings ?? [])
        .filter((e) => e.overrideSource === "BRAND")
        .map((e) => e.id),
    );
    const { allowed: ids, blocked } = partitionBulkTargetsByBrandLock(
      Array.from(selectedIds),
      brandLockedIds,
      action,
    );
    if (blocked.length > 0) {
      toast.info(
        `Skipped ${blocked.length} post${
          blocked.length === 1 ? "" : "s"
        } your brand set the payout on, ask them to change those.`,
      );
    }
    if (ids.length === 0) return;
    if (ids.length > MAX_BULK_SELECTION) {
      toast.error(
        `Can only update ${MAX_BULK_SELECTION} posts at a time. Narrow your selection.`,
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
      // Each earning carries its OWN row's deal into its own PATCH.
      const campaignIdByEarning = new Map(
        (data?.earnings ?? []).map((e) => [e.id, e.campaignId] as const),
      );
      const result = await applyBulkAction({
        earningIds: ids,
        action,
        amount,
        campaignIdByEarning,
      });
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
      fetchFinances({ mutated: true });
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
    // incomeView is deliberately NOT a dependency: both views consume the
    // same payload, so the toggle swaps chart highlights without a refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignFilter, timePeriod, customStart, customEnd]);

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

  // Unified chart data — BOTH views render this one chart when the server
  // sent projection buckets (any bounded period): actual earnings + bonuses
  // bucketed into the SAME weekly windows as the projected series. Empty for
  // "All Time" / incomplete custom ranges → the history-only chart instead.
  const unifiedChartData = useMemo(
    () =>
      buildUnifiedChartData(
        data?.earnings ?? [],
        data?.campaignEarnings ?? [],
        data?.projection?.buckets ?? [],
      ),
    [data],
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

  // The loader only before the first payload: a period or deal switch (or a
  // refresh) keeps the page, and the calendar with its month cache, mounted
  // while the new payload loads (review F4, 2026-10-20). Swapping the whole
  // page for a loader remounted the calendar and re-read its month each time.
  if (isLoading && !data) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-center">
        <h1 className="text-2xl font-bold text-themed">Finances</h1>
        <p className="max-w-md text-themed-muted">
          {loadError ?? "We couldn't load your earnings."} Nothing has been
          lost. This page just could not read them.
        </p>
        <Button variant="secondary" onClick={() => fetchFinances()}>
          Try again
        </Button>
      </div>
    );
  }

  // `data` answers an older selection: a switch is in flight (`isLoading`),
  // or it failed. Busy: every data-driven section is marked aria-busy and
  // dimmed, the top cards wait. Unavailable: no old figure under the new
  // label at all, just the error and a retry (review, 2026-10-20).
  // Derived, not only `isLoading`: the commit where the selection changed
  // runs before the read's effect sets it, and must read as busy, never as
  // a role=alert failure (review N4). Unavailable needs a REAL failure for
  // the live selection.
  const stale = dataKey !== selectionKey;
  const unavailable = !isLoading && stale && failedKey === selectionKey;
  const busy = isLoading || (stale && !unavailable);
  const regionProps = {
    "aria-busy": busy || undefined,
    className: busy ? "pointer-events-none select-none opacity-50 transition-opacity" : "transition-opacity",
  };

  const selectedCampaignName = campaignFilter
    ? data.campaigns.find((c) => c.id === campaignFilter)?.name ?? "Unknown"
    : "All UGC Deals";

  const selectedTimeName = timePeriod === "custom" && (customStart || customEnd)
    ? `${customStart ? format(new Date(customStart), "MMM d") : "..."} to ${customEnd ? format(new Date(customEnd), "MMM d") : "..."}`
    : TIME_OPTIONS.find((t) => t.value === timePeriod)?.label ?? "All Time";
  const selectedSortName = SORT_OPTIONS.find((s) => s.value === sortBy)?.label ?? "Most Recent";

  // ── Projection lens (display only — never feeds payouts) ────────────────
  const projection = data.projection;
  // Why the projection block may be missing on the Projected lens.
  const projectionUnavailableHint =
    incomeView === "projected" && !projection
      ? timePeriod === "custom" && !(customStart && customEnd)
        ? "Pick both a start and an end date to project a custom range."
        : "Projection unavailable for this selection."
      : null;

  // ── Profit (display only) ──────────────────────────────────────────────
  // Same period as the earnings above, and the same deal filter: a deal's
  // costs lower that deal's profit; general costs lower only the overall.
  const expenseTotals = expenses
    ? totalExpenses(
        expenses,
        periodWindow(timePeriod, customStart, customEnd),
        todayLocalISODate(),
        campaignFilter || null,
      )
    : null;
  const profit = expenseTotals
    ? profitOf(toCents(filteredSummary.totalEarned), expenseTotals.totalCents)
    : null;
  const profitStats =
    expenseTotals && profit
      ? [
          { label: "Profit", value: fmtMoney(profit.profitCents / 100), icon: Wallet, meaning: "money" as const, negative: profit.profitCents < 0 },
        ]
      : [];

  // ONE HOME PER FIGURE (owner, 2026-10-20: "dont have ui repeating same
  // info multiple times"). No "This Month" card: the calendar below, with its
  // month arrows, is where a month's earnings live ("Income earned so far").
  // No missed-earnings card: the calendar side panel ("Lost this month") is
  // its only home.
  // Profit joins this row instead of sitting alone in a row of its own.
  //
  // This Month is the calendar's own scope (same month bounds, same deal,
  // same buildProjection): its "Projected income" and "Income earned so far"
  // are the home, so the top row drops its Earned / Projected cards then.
  const monthScope = timePeriod === "month";
  const allStats: Array<{
    label: string;
    value: string;
    icon: typeof DollarSign;
    meaning: "money" | "performance" | "content";
    negative?: boolean;
    calendarHome?: boolean;
  }> =
    incomeView === "current"
      ? [
          { label: "Total Earned", value: fmtMoney(filteredSummary.totalEarned), icon: DollarSign, meaning: "money" as const, calendarHome: true },
          { label: "Avg per Video", value: fmtMoney(filteredSummary.avgPerVideo), icon: TrendingUp, meaning: "performance" as const },
          { label: "Total Videos", value: filteredSummary.totalVideos.toString(), icon: VideoIcon, meaning: "content" as const },
          ...profitStats,
        ]
      : [
          // Named for the picked period: the calendar's "Projected income" /
          // "Income earned so far" are the displayed MONTH's (D4, review).
          { label: `Projected · ${selectedTimeName}`, value: projection ? fmtMoney(projection.totals.projected) : "-", icon: TrendingUp, meaning: "performance" as const, calendarHome: true },
          { label: `Earned · ${selectedTimeName}`, value: fmtMoney(filteredSummary.totalEarned), icon: DollarSign, meaning: "money" as const, calendarHome: true },
          { label: "Max Posts", value: projection ? projection.totals.maxPosts.toLocaleString() : "-", icon: VideoIcon, meaning: "content" as const },
          {
            label: "Avg Base Pay / Post",
            value:
              projection && projection.totals.maxPosts > 0
                ? fmtMoney(projection.totals.projected / projection.totals.maxPosts)
                : "-",
            icon: DollarSign,
            meaning: "money" as const,
          },
        ];
  const stats = monthScope ? allStats.filter((st) => !st.calendarHome) : allStats;

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-themed">
            Finances
          </h1>
          <p className="mt-2 text-themed-muted">Track your earnings across UGC deals.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={handleRefreshViews} isLoading={isRefreshing} disabled={isRefreshing}>
            {!isRefreshing && <RefreshCw className="w-4 h-4 mr-2" />}
            {isRefreshing ? "Refreshing..." : "Refresh Views"}
          </Button>
          <Button variant="secondary" size="sm" onClick={exportCSV}>
            <Download className="w-4 h-4 mr-2" />
            Export CSV
          </Button>
        </div>
      </div>

      {/* ── Projection lens ───────────────────────────────────────────────
          Owner, 2026-08-31, on the old full-width caption: *"put this in an
          i icon hover effect"*.

          ⚠️ ONLY THE DEFINITION MOVED. The two conditional lines below are
          NOT explanation, they are the answer to "why is my chart empty" —
          `projectionUnavailableHint` names a missing input, and the All Time
          line says the lens needs a bounded period. Hiding either behind a
          hover leaves a blank chart with no visible reason, which is the
          support ticket this caption existed to prevent. They stay on screen;
          only the "what a projection is" sentence went into the tooltip. */}
      {incomeView === "projected" && (
        <div className="flex flex-col gap-1 text-xs text-themed-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-[var(--color-primary)]">Projection</span>
            <HoverTipProvider delayDuration={0}>
              <HoverTip>
                <HoverTipTrigger asChild>
                  {/* A real button, not a bare icon: Radix opens on focus as
                      well as hover, so this is reachable by keyboard. */}
                  <button
                    type="button"
                    aria-label="What a projection is"
                    data-testid="projection-info"
                    className="inline-flex items-center justify-center rounded-sm text-themed-dim transition-colors hover:text-themed-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-primary)]"
                  >
                    <Info className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </HoverTipTrigger>
                <HoverTipContent side="bottom" className="max-w-xs">
                  {projectionFormula(timePeriod)}, with bonuses and CPM excluded.
                  Display only. Payouts always come from real posts.
                </HoverTipContent>
              </HoverTip>
            </HoverTipProvider>
          </span>
          {projectionUnavailableHint && (
            <span className="text-[var(--color-warning)]">{projectionUnavailableHint}</span>
          )}
          {timePeriod === "all" && projection && (
            <span>
              The projected line needs a bounded period. Pick a week, month,
              year, or custom range to see it on the chart.
            </span>
          )}
        </div>
      )}

      {/* Summary Cards */}
      <div
        data-tutorial="earnings-summary"
        data-testid="summary-row"
        // Three cards (no Profit: expenses private or not loaded) go three
        // across from sm, so no card sits alone on a row of its own.
        className={`grid grid-cols-1 gap-4 ${SUMMARY_COLS[stats.length] ?? SUMMARY_COLS[4]}`}
      >
        {stats.map((stat, i) => (
          <motion.div
            key={stat.label}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.08 }}
          >
            <Card className="p-5 min-w-0">
              <div className="flex items-center gap-3 mb-3 min-w-0">
                <MeaningIcon
                  meaning={stat.meaning}
                  icon={stat.icon}
                  tile
                  tileSize={32}
                  className="w-4 h-4"
                  tileClassName="rounded-xl"
                />
                <span className="text-xs text-themed-dim truncate">{stat.label}</span>
              </div>
              <p
                className={`text-xl sm:text-2xl font-bold truncate tabular-nums ${stat.negative ? "text-[var(--color-danger)]" : "text-themed"}`}
                title={busy || unavailable ? undefined : stat.value}
                aria-busy={busy || undefined}
              >
                {/* A refetch keeps the page mounted: never the last period's
                    figure under the newly picked period's label. */}
                {unavailable ? (
                  "—"
                ) : busy ? (
                  <span
                    aria-hidden
                    data-testid="stat-pending"
                    className="inline-block h-6 w-24 rounded align-middle bg-[var(--surface-hover)]"
                  />
                ) : (
                  stat.value
                )}
              </p>
            </Card>
          </motion.div>
        ))}
      </div>

      <EarningsCalendar
        campaignId={campaignFilter || null}
        // /finances shows Avg per Video in its top row: one home per figure.
        variant="finances"
        // Only a data change (views refreshed, a pay edit, a bulk action)
        // drops the calendar's month cache and re-reads the shown month.
        revision={calendarRevision}
        overTime={
          unavailable ? (
            <ChartEmpty
              message={loadError ?? "We couldn't load your earnings."}
              hint="Pick the period again to retry."
            />
          ) : (
          <div {...regionProps} data-testid="over-time-region">
          {unifiedChartData.length > 0 ? (
            <UnifiedEarningsChart
              data={unifiedChartData}
              view={incomeView}
              onViewChange={setIncomeView}
            />
          ) : chartData.length > 0 ? (
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="earningsGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--chart-1)" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="var(--chart-1)" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="bonusGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--chart-3)" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="var(--chart-3)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
                <XAxis
                  dataKey="week"
                  tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `$${v}`}
                />
                <Tooltip content={<CustomTooltip />} />
                <Area type="monotone" stackId="earned" dataKey="earnings" stroke="var(--chart-1)" strokeWidth={2} fill="url(#earningsGrad)" dot={false} />
                {chartHasBonus && (
                  <Area type="monotone" stackId="earned" dataKey="bonus" stroke="var(--chart-3)" strokeWidth={2} fill="url(#bonusGrad)" dot={false} />
                )}
              </AreaChart>
            </ResponsiveContainer>
          </div>
          ) : (
            <ChartEmpty
              message="No earnings in this window"
              hint="Widen the range to reach older posts."
            />
          )}
          </div>
          )
        }
      />

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        {/* Campaign filter */}
        <div className="relative">
          <button
            onClick={() => { setShowCampaignDropdown(!showCampaignDropdown); setShowTimeDropdown(false); setShowSortDropdown(false); }}
            className="flex items-center gap-2 px-4 py-2 rounded-xl glass-panel text-sm text-themed hover:border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] transition-colors"
          >
            {selectedCampaignName}
            <ChevronDown className="w-3.5 h-3.5 text-themed-dim" />
          </button>
          {showCampaignDropdown && (
            <div className="absolute top-full left-0 mt-1 w-56 rounded-xl bg-[var(--surface)] border border-themed shadow-xl z-20 overflow-hidden">
              <button
                onClick={() => { setCampaignFilter(""); setShowCampaignDropdown(false); }}
                className={`w-full text-left px-4 py-2.5 text-sm transition-colors ${
                  !campaignFilter ? "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)]" : "text-themed bg-themed-hover"
                }`}
              >
                All UGC Deals
              </button>
              {data.campaigns.map((c) => (
                <button
                  key={c.id}
                  onClick={() => { setCampaignFilter(c.id); setShowCampaignDropdown(false); }}
                  className={`w-full text-left px-4 py-2.5 text-sm transition-colors ${
                    campaignFilter === c.id ? "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)]" : "text-themed bg-themed-hover"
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
            className="flex items-center gap-2 px-4 py-2 rounded-xl glass-panel text-sm text-themed hover:border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] transition-colors"
          >
            <MeaningIcon meaning="schedule" icon={Calendar} className="w-3.5 h-3.5" />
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
                    timePeriod === opt.value ? "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)]" : "text-themed bg-themed-hover"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Income view — Current | Projected (display only) */}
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
                  ? "Actual earnings: exactly today's numbers"
                  : `${projectionFormula(timePeriod)} (display only)`
              }
              className={`px-3 py-1.5 rounded-lg text-sm transition-colors ${
                incomeView === opt.value
                  ? "bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] text-[var(--color-primary)] font-medium"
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
            className="flex items-center gap-2 px-4 py-2 rounded-xl glass-panel text-sm text-themed hover:border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] transition-colors"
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
                    sortBy === opt.value ? "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)]" : "text-themed bg-themed-hover"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

      </div>

      {unavailable && (
        <Card role="alert" data-testid="selection-unavailable" className="p-8 text-center">
          <p className="text-themed">
            {loadError ?? "We couldn't load your earnings."}
          </p>
          <p className="mt-1 text-sm text-themed-muted">
            Nothing is shown for {selectedCampaignName} · {selectedTimeName} until it loads.
          </p>
          <Button className="mt-4" variant="secondary" onClick={() => fetchFinances()}>
            Try again
          </Button>
        </Card>
      )}

      {!unavailable && (
      <div {...regionProps} data-testid="deal-summary-region">
      {/* Brand Campaign Summary — swaps to the projection lines on the
          Projected lens (same campaigns, display-only math). */}
      {incomeView === "current" ? (
        <BrandEarningsSummary
          lines={data.campaignEarnings ?? []}
          payInfo={payInfoByCampaign}
          onPaySaved={() => {
            // Repull the pay structures AND the earnings — bonus tiers feed
            // the server-side aggregate lines.
            fetchCampaignPayInfo();
            fetchFinances({ mutated: true });
          }}
          expenseCentsByCampaign={expenseTotals?.byCampaign ?? {}}
        />
      ) : (
        <ProjectionBySummary projection={projection} />
      )}
      </div>
      )}

      {expenses && (
        <ExpensesCard
          expenses={expenses}
          campaigns={data.campaigns}
          defaultCampaignId={campaignFilter}
          onChanged={fetchExpenses}
        />
      )}

      {/* Bulk-select summary bar — shows whenever ≥1 row is selected */}
      {!unavailable && selectedIds.size > 0 && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          className="sticky top-2 z-30 flex flex-wrap items-center justify-between gap-3 rounded-xl glass-panel border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] px-4 py-2.5 shadow-lg"
          role="region"
          aria-label="Bulk selection actions"
        >
          <div className="flex items-center gap-2 text-sm text-themed">
            <CheckSquare className="w-4 h-4 text-[var(--color-primary)]" />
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
              title="Reset selected payments to the UGC deal-computed amount and clear any custom override"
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
      {!unavailable && (
      <div data-tutorial="earnings-table" data-testid="earnings-table-region" {...regionProps}>
      {filteredEarnings.length === 0 ? (
        <Card className="p-12 text-center">
          <DollarSign className="w-12 h-12 mx-auto mb-4 text-themed-dim" />
          <p className="text-lg text-themed-dim">No earnings yet.</p>
          <p className="text-sm text-themed-dim mt-1">Videos posted on accounts linked to UGC deals with payment settings will show here.</p>
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="px-4 pt-3 pb-1 text-xs text-themed-dim">
            Tip: click a post&apos;s payment amount to set a custom amount or
            ignore it. Use the checkboxes to apply changes to several posts
            at once.
          </div>
          {/* Below `sm` the 9-column table reflows into a 3-line card row
              (title + payment / campaign + date / views + bonus), the same
              shape the planner row uses. The table only becomes a real table
              at `sm` and up, so it has no wide intrinsic width to scroll.
              Guarded by __tests__/design/mobile-table-reflow.test.ts. */}
          <div className="overflow-x-visible sm:overflow-x-auto">
            <table className="w-full text-sm block sm:table">
              <thead className="block sm:table-header-group">
                <tr className="border-b border-themed flex items-center sm:table-row">
                  <th className="flex items-center gap-2 px-3 py-2 text-left sm:table-cell sm:w-10 sm:py-3 sm:text-center">
                    {/* `sm:contents` dissolves this label at desktop so the
                        header cell keeps its original centred checkbox. On
                        phones it is the 44px hit area (§4), padding the hit
                        area and not the 14px visual box. */}
                    <label className="flex items-center gap-2 min-h-11 cursor-pointer sm:contents">
                    <input
                      type="checkbox"
                      aria-label="Select all visible payments"
                      checked={masterCheckboxState === "all"}
                      ref={(el) => {
                        if (el) el.indeterminate = masterCheckboxState === "some";
                      }}
                      onChange={(ev) => {
                        ev.stopPropagation();
                        // The branch is driven by `masterCheckboxState`, NEVER by
                        // `ev.target.checked` — see the docblock on
                        // `nextSelectionForMasterToggle`. Reading the DOM's
                        // checked flag here made the control impossible to clear
                        // whenever the visible count exceeded MAX_BULK_SELECTION.
                        if (
                          masterCheckboxState === "none" &&
                          visibleIds.length > MAX_BULK_SELECTION
                        ) {
                          toast.error(
                            `Max ${MAX_BULK_SELECTION} at a time, selected first ${MAX_BULK_SELECTION}`,
                          );
                        }
                        setSelectedIds((prev) =>
                          nextSelectionForMasterToggle(
                            masterCheckboxState,
                            prev,
                            visibleIds,
                            MAX_BULK_SELECTION,
                          ),
                        );
                      }}
                      onClick={(ev) => ev.stopPropagation()}
                      className="w-3.5 h-3.5 rounded border-themed accent-[var(--color-primary)] cursor-pointer"
                    />
                    <span className="text-xs text-themed-dim sm:hidden">Select all</span>
                    </label>
                  </th>
                  <th className="hidden text-left px-4 py-3 text-xs text-themed-dim font-medium sm:table-cell">Date</th>
                  <th className="hidden text-left px-4 py-3 text-xs text-themed-dim font-medium sm:table-cell">Video</th>
                  <th className="hidden text-left px-4 py-3 text-xs text-themed-dim font-medium sm:table-cell">UGC Deal</th>
                  <th className="hidden text-right px-4 py-3 text-xs text-themed-dim font-medium sm:table-cell">Views</th>
                  <th className="hidden text-right px-4 py-3 text-xs text-themed-dim font-medium sm:table-cell">Base</th>
                  {/* CPM shares this column with the tier bonus: a deal has
                      one or the other, and the mobile layout below is an
                      explicit row/col grid that a seventh column would break. */}
                  <th className="hidden text-right px-4 py-3 text-xs text-themed-dim font-medium sm:table-cell">Tier / Bonus / CPM</th>
                  <th className="hidden text-right px-4 py-3 text-xs text-themed-dim font-medium sm:table-cell">Payment</th>
                  <th className="hidden text-center px-4 py-3 text-xs text-themed-dim font-medium sm:table-cell">Links</th>
                </tr>
              </thead>
              <tbody className="block sm:table-row-group">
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
                    className={`grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-0 px-2 py-1.5 leading-tight sm:table-row sm:gap-0 sm:p-0 sm:leading-[inherit] border-b border-themed last:border-0 bg-themed-hover transition-all cursor-pointer ${isIgnored ? "opacity-50" : ""} ${isSelected ? "bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)]" : ""}`}
                  >
                    <td className="col-start-1 row-start-1 row-span-3 flex items-center justify-center sm:table-cell sm:px-3 sm:py-3 sm:text-center">
                      <label className="flex items-center justify-center min-h-11 min-w-11 cursor-pointer sm:contents">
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
                        className="w-3.5 h-3.5 rounded border-themed accent-[var(--color-primary)] cursor-pointer"
                      />
                      </label>
                    </td>
                    <td className={`col-start-3 row-start-2 justify-self-end text-xs text-themed-dim sm:table-cell sm:text-sm sm:text-themed-muted sm:px-4 sm:py-3 whitespace-nowrap ${isIgnored ? "line-through" : ""}`}>
                      {format(new Date(e.postedAt), "MMM d, yyyy")}
                    </td>
                    <td className="col-start-2 col-span-2 row-start-1 min-w-0 sm:table-cell sm:px-4 sm:py-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <VideoIcon className="w-3.5 h-3.5 text-[color-mix(in_srgb,var(--color-primary)_70%,transparent)] shrink-0" />
                        {/* At phone width the title gets the whole column
                            instead of a 180px cap, so a row stays identifiable
                            beside its payment. The cap returns at `sm`. */}
                        <span className={`text-themed truncate min-w-0 sm:max-w-[180px] hover:text-[var(--color-primary)] transition-colors ${isIgnored ? "line-through" : ""}`}>{e.description}</span>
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
                    <td className={`col-start-2 row-start-2 min-w-0 truncate text-xs text-themed-muted sm:table-cell sm:text-sm sm:px-4 sm:py-3 sm:overflow-visible sm:whitespace-normal ${isIgnored ? "line-through" : ""}`}>{e.campaignName}</td>
                    <td className="col-start-2 row-start-3 text-xs text-themed-muted sm:table-cell sm:text-sm sm:text-themed sm:text-right sm:px-4 sm:py-3">
                      <span className="flex items-center gap-1 tabular-nums sm:justify-end">
                        <Eye className="w-3 h-3 text-themed-dim" />
                        {fmtViews(e.totalViews)}
                      </span>
                    </td>
                    {/* Base is the one number a creator can re-derive, so it
                        moves into the payment modal on phones rather than
                        buying a fourth line. */}
                    <td className="hidden sm:table-cell px-4 py-3 text-right tabular-nums text-themed-muted">
                      {isOverride ? <span className="text-themed-dim">-</span> : fmtMoney(e.basePay)}
                    </td>
                    <td className="col-start-3 row-start-3 justify-self-end text-xs tabular-nums sm:table-cell sm:text-sm sm:px-4 sm:py-3 sm:text-right">
                      {/* CPM was computed by the API and rendered NOWHERE, so
                          on a CPM deal Base + Bonus could never add up to
                          Payment and the creator had no way to see why. `bonus`
                          is always 0 per-row (the view bonus is a per-campaign
                          aggregate line), so these two branches never collide. */}
                      {isOverride ? (
                        <span className="text-themed-dim">Custom</span>
                      ) : e.bonus > 0 ? (
                        <span className="text-[var(--color-success)]">
                          {fmtMoney(e.bonus)}
                          {e.tier && <span className="text-xs text-themed-dim ml-1">({e.tier})</span>}
                        </span>
                      ) : e.cpm > 0 ? (
                        <span className="text-[var(--color-success)]">
                          {fmtMoney(e.cpm)}
                          <span className="text-xs text-themed-dim ml-1">(CPM)</span>
                        </span>
                      ) : (
                        <span className="text-themed-dim">-</span>
                      )}
                    </td>
                    {/* Clickable payment amount → opens PaymentControlModal.
                        On phones it sits on line 1 beside the title, so the
                        row answers "which post" and "what it paid" at once. */}
                    <td className="col-start-4 row-start-1 row-span-3 self-center justify-self-end tabular-nums sm:table-cell sm:px-4 sm:py-3 sm:text-right">
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setEditingRow(e);
                        }}
                        title="Click to set a custom amount or ignore this post"
                        aria-label={`Edit payment for ${e.description}`}
                        className={`group inline-flex items-center gap-1.5 rounded-lg px-2 py-1 min-h-11 sm:min-h-0 -mr-2 font-semibold tabular-nums transition-colors ${
                          isIgnored
                            ? "text-themed-dim hover:bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)]"
                            : "text-themed hover:bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] hover:text-[var(--color-success)]"
                        }`}
                      >
                        <span className={isIgnored ? "line-through" : ""}>
                          {fmtMoney(e.totalEarned)}
                        </span>
                        <Pencil className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity text-themed-dim" />
                      </button>
                    </td>
                    {/* Platform links drop below `sm`; the row itself opens
                        the post detail, which carries the same links. */}
                    <td className="hidden sm:table-cell px-4 py-3">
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
                              className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs surface-secondary hover:bg-[var(--surface-tertiary)] transition-colors text-themed-muted hover:text-themed"
                              title={`${t.platform} ${formatHandle(t.username)} (${formatViewCount(t.viewCount)} views)`}
                            >
                              {t.platform === "INSTAGRAM" ? (
                                <Instagram className="w-3 h-3" />
                              ) : t.platform === "YOUTUBE" ? (
                                <Youtube className="w-3 h-3 text-[var(--color-danger)]" />
                              ) : (
                                <TikTokIcon className="w-3 h-3" />
                              )}
                              <span>{formatViewCount(t.viewCount)}</span>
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
        </Card>
      )}
      </div>
      )}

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
            // A brand-set override is read-only to the creator — the server 403s
            // any override change OR exclude on it, so the modal disables its
            // controls to match (see components/finances/PaymentControlModal).
            brandLocked={editingRow.overrideSource === "BRAND"}
            onSave={(next) =>
              savePaymentControl(editingRow.id, next, editingRow.campaignId)
            }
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
