"use client";

import { useEffect, useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { VideoLinks } from "@/components/ui/VideoLinks";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { OverrideEditPopover } from "@/components/finances/OverrideEditPopover";
import { BulkOverrideBar } from "@/components/finances/BulkOverrideBar";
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
  Youtube,
  Pencil,
  CheckSquare,
} from "lucide-react";
import { useToast } from "@/lib/toast-context";
import dayjs from "dayjs";

type TimePeriod = "week" | "month" | "year" | "all" | "custom";
type SortBy = "date" | "earnings" | "views";

interface EarningRow {
  id: string;
  description: string;
  postedAt: string;
  campaignId: string | null;
  campaignName: string;
  videoFilename: string;
  totalViews: number;
  basePay: number;
  bonus: number;
  totalEarned: number;
  tier: string | null;
  isManualOverride: boolean;
  scheduledPostId: string | null;
  targets: {
    platform: string;
    username: string;
    viewCount: number | null;
    platformPostId: string | null;
  }[];
}

const MAX_BULK_SELECTION = 200;

interface FinancesData {
  summary: {
    totalEarned: number;
    thisMonth: number;
    avgPerVideo: number;
    totalVideos: number;
  };
  earnings: EarningRow[];
  campaigns: { id: string; name: string }[];
}

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

const CustomTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white/95 dark:bg-[var(--background)]/95 border border-themed rounded-xl p-3 text-sm shadow-xl">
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
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

const TIME_OPTIONS: { label: string; value: TimePeriod }[] = [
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

interface BrandCampaignSummary {
  campaignId: string;
  campaignName: string;
  videoCount: number;
  totalViews: number;
  basePay: number;
  bonus: number;
  totalEarned: number;
}

function BrandEarningsSummary({
  earnings,
  campaigns,
  excludedIds,
}: {
  earnings: EarningRow[];
  campaigns: { id: string; name: string }[];
  excludedIds: Set<string>;
}) {
  const brandSummaries = useMemo(() => {
    const map = new Map<string, BrandCampaignSummary>();
    for (const e of earnings) {
      if (!e.campaignId || excludedIds.has(e.id)) continue;
      const existing = map.get(e.campaignId);
      if (existing) {
        map.set(e.campaignId, {
          ...existing,
          videoCount: existing.videoCount + 1,
          totalViews: existing.totalViews + e.totalViews,
          basePay: existing.basePay + e.basePay,
          bonus: existing.bonus + e.bonus,
          totalEarned: existing.totalEarned + e.totalEarned,
        });
      } else {
        map.set(e.campaignId, {
          campaignId: e.campaignId,
          campaignName: e.campaignName,
          videoCount: 1,
          totalViews: e.totalViews,
          basePay: e.basePay,
          bonus: e.bonus,
          totalEarned: e.totalEarned,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.totalEarned - a.totalEarned);
  }, [earnings, excludedIds]);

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
              {s.bonus > 0 && (
                <p className="text-xs text-emerald-400">+{fmtMoney(s.bonus)} bonus</p>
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
  const [timePeriod, setTimePeriod] = useState<TimePeriod>("all");
  const [sortBy, setSortBy] = useState<SortBy>("date");
  const [showTimeDropdown, setShowTimeDropdown] = useState(false);
  const [showSortDropdown, setShowSortDropdown] = useState(false);
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());

  // Override state
  const [editingOverrideId, setEditingOverrideId] = useState<string | null>(null);

  // Bulk select state
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const toggleExclude = async (id: string) => {
    const wasExcluded = excludedIds.has(id);
    // Optimistic update
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    try {
      const res = await fetch("/api/finances/exclude", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, exclude: !wasExcluded }),
      });
      if (!res.ok) throw new Error("Failed to update");
    } catch {
      // Revert on failure
      setExcludedIds((prev) => {
        const next = new Set(prev);
        if (wasExcluded) next.delete(id);
        else next.add(id);
        return next;
      });
    }
  };

  const fetchFinances = () => {
    const params = new URLSearchParams();
    if (campaignFilter) params.set("campaignId", campaignFilter);
    setIsLoading(true);
    fetch(`/api/finances?${params}`)
      .then((res) => {
        if (!res.ok) throw new Error("Failed to load finances");
        return res.json();
      })
      .then((d) => {
        setData(d);
        // Initialize excluded set from API data
        if (d?.earnings) {
          setExcludedIds(new Set(
            d.earnings.filter((e: { excluded?: boolean }) => e.excluded).map((e: { id: string }) => e.id)
          ));
        }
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

  // ── Override handlers ───────────────────────────────────────────────────

  const applyRowOverride = async (
    earningId: string,
    amount: number | null,
  ): Promise<void> => {
    try {
      const res = await fetch("/api/finances/override", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ earningId, amount }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      toast.success(amount === null ? "Reset to automatic" : "Override saved");
      setEditingOverrideId(null);
      fetchFinances();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to update earning",
      );
    }
  };

  const applyBulkOverride = async (amount: number | null): Promise<void> => {
    if (selectedIds.size === 0) return;
    if (selectedIds.size > MAX_BULK_SELECTION) {
      toast.error(`Max ${MAX_BULK_SELECTION} at a time`);
      return;
    }
    try {
      const res = await fetch("/api/finances/override/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          earningIds: Array.from(selectedIds),
          amount,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json = await res.json();
      toast.success(
        amount === null
          ? `Reset ${json.updatedRows ?? selectedIds.size} earnings to auto`
          : `Updated ${json.updatedRows ?? selectedIds.size} earnings`,
      );
      setSelectedIds(new Set());
      setIsSelectMode(false);
      fetchFinances();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to update earnings",
      );
    }
  };

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else {
        if (next.size >= MAX_BULK_SELECTION) {
          toast.error(`Max ${MAX_BULK_SELECTION} at a time`);
          return prev;
        }
        next.add(id);
      }
      return next;
    });
  };

  const exitSelectMode = () => {
    setIsSelectMode(false);
    setSelectedIds(new Set());
  };

  useEffect(() => {
    fetchFinances();
  }, [campaignFilter]);

  // Filter by time period then sort
  const filteredEarnings = useMemo(() => {
    if (!data?.earnings) return [];
    let filtered = data.earnings;

    if (timePeriod === "custom") {
      if (customStart) {
        const start = dayjs(customStart).startOf("day");
        filtered = filtered.filter((e) => dayjs(e.postedAt).isAfter(start) || dayjs(e.postedAt).isSame(start));
      }
      if (customEnd) {
        const end = dayjs(customEnd).endOf("day");
        filtered = filtered.filter((e) => dayjs(e.postedAt).isBefore(end) || dayjs(e.postedAt).isSame(end));
      }
    } else if (timePeriod !== "all") {
      const now = dayjs();
      const cutoff =
        timePeriod === "week" ? now.startOf("week") :
        timePeriod === "month" ? now.startOf("month") :
        now.startOf("year");
      filtered = filtered.filter((e) => dayjs(e.postedAt).isAfter(cutoff) || dayjs(e.postedAt).isSame(cutoff));
    }

    const sorted = [...filtered];
    if (sortBy === "earnings") {
      sorted.sort((a, b) => b.totalEarned - a.totalEarned);
    } else if (sortBy === "views") {
      sorted.sort((a, b) => b.totalViews - a.totalViews);
    } else {
      sorted.sort((a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime());
    }
    return sorted;
  }, [data, timePeriod, sortBy, customStart, customEnd]);

  // Summary for filtered period (excluding toggled-off videos)
  const filteredSummary = useMemo(() => {
    const counted = filteredEarnings.filter((e) => !excludedIds.has(e.id));
    const totalEarned = counted.reduce((s, e) => s + e.totalEarned, 0);
    const totalVideos = counted.length;
    const avgPerVideo = totalVideos > 0 ? totalEarned / totalVideos : 0;
    const thisMonthStart = dayjs().startOf("month").toDate();
    const thisMonth = counted
      .filter((e) => new Date(e.postedAt) >= thisMonthStart)
      .reduce((s, e) => s + e.totalEarned, 0);
    return { totalEarned, thisMonth, avgPerVideo, totalVideos };
  }, [filteredEarnings, excludedIds]);

  // Chart data — group earnings by week
  const chartData = useMemo(() => {
    if (!filteredEarnings.length) return [];
    const weeks = new Map<string, number>();
    for (const e of filteredEarnings) {
      const week = dayjs(e.postedAt).startOf("week").format("MMM D");
      weeks.set(week, (weeks.get(week) ?? 0) + e.totalEarned);
    }
    return Array.from(weeks.entries())
      .map(([week, earnings]) => ({ week, earnings }))
      .reverse();
  }, [filteredEarnings]);

  const exportCSV = () => {
    if (!filteredEarnings.length) return;
    const headers = ["Date", "Campaign", "Description", "Views", "Base Pay", "Bonus", "Total Earned", "Tier"];
    const rows = filteredEarnings.map((e) => [
      dayjs(e.postedAt).format("YYYY-MM-DD"),
      e.campaignName,
      `"${e.description.replace(/"/g, '""')}"`,
      e.totalViews,
      e.basePay.toFixed(2),
      e.bonus.toFixed(2),
      e.totalEarned.toFixed(2),
      e.tier ?? "",
    ]);
    const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `earnings-${dayjs().format("YYYY-MM-DD")}.csv`;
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
    ? `${customStart ? dayjs(customStart).format("MMM D") : "..."} – ${customEnd ? dayjs(customEnd).format("MMM D") : "..."}`
    : TIME_OPTIONS.find((t) => t.value === timePeriod)?.label ?? "All Time";
  const selectedSortName = SORT_OPTIONS.find((s) => s.value === sortBy)?.label ?? "Most Recent";

  const stats = [
    { label: "Total Earned", value: fmtMoney(filteredSummary.totalEarned), icon: DollarSign, color: "text-emerald-400" },
    { label: "This Month", value: fmtMoney(filteredSummary.thisMonth), icon: Calendar, color: "text-blue-500" },
    { label: "Avg per Video", value: fmtMoney(filteredSummary.avgPerVideo), icon: TrendingUp, color: "text-blue-400" },
    { label: "Total Videos", value: filteredSummary.totalVideos.toString(), icon: VideoIcon, color: "text-blue-400" },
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

      {/* Summary Cards */}
      <div data-tutorial="earnings-summary" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((stat, i) => (
          <motion.div
            key={stat.label}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.08 }}
          >
            <GlassCard className="p-5">
              <div className="flex items-center gap-3 mb-3">
                <div className={`p-2 rounded-xl surface-secondary ${stat.color}`}>
                  <stat.icon className="w-4 h-4" />
                </div>
                <span className="text-xs text-themed-dim">{stat.label}</span>
              </div>
              <p className="text-2xl font-bold text-themed">{stat.value}</p>
            </GlassCard>
          </motion.div>
        ))}
      </div>

      {/* Earnings Chart */}
      {chartData.length > 0 && (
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
                <Area type="monotone" dataKey="earnings" stroke="#34d399" strokeWidth={2} fill="url(#earningsGrad)" dot={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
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
            <div className="absolute top-full left-0 mt-1 w-56 rounded-xl glass-panel border border-themed shadow-xl z-20 overflow-hidden">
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
            <div className="absolute top-full left-0 mt-1 w-44 rounded-xl glass-panel border border-themed shadow-xl z-20 overflow-hidden">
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

        {/* Custom date range pickers */}
        {timePeriod === "custom" && (
          <div className="flex items-center gap-2">
            <DateTimePicker
              value={customStart}
              onChange={setCustomStart}
              max={customEnd || undefined}
              placeholder="Start date"
              size="sm"
              theme="light"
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
              theme="light"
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
            <div className="absolute top-full left-0 mt-1 w-48 rounded-xl glass-panel border border-themed shadow-xl z-20 overflow-hidden">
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

        {/* Select toggle */}
        <button
          onClick={() => {
            if (isSelectMode) exitSelectMode();
            else setIsSelectMode(true);
          }}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm transition-colors ${
            isSelectMode
              ? "bg-blue-600/15 text-blue-500 border border-blue-500/40"
              : "glass-panel text-themed hover:border-blue-600/30"
          }`}
          title={isSelectMode ? "Exit select mode" : "Bulk override earnings"}
        >
          <CheckSquare className="w-3.5 h-3.5" />
          {isSelectMode ? "Cancel select" : "Select"}
        </button>
      </div>

      {/* Brand Campaign Summary */}
      <BrandEarningsSummary earnings={filteredEarnings} campaigns={data.campaigns} excludedIds={excludedIds} />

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
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-themed">
                  {isSelectMode && (
                    <th className="text-center px-2 py-3 text-xs text-themed-dim font-medium w-8">
                      <input
                        type="checkbox"
                        checked={
                          filteredEarnings.length > 0 &&
                          filteredEarnings.every((e) => selectedIds.has(e.id))
                        }
                        ref={(el) => {
                          if (el) {
                            const someSelected = filteredEarnings.some((e) =>
                              selectedIds.has(e.id),
                            );
                            const allSelected = filteredEarnings.every((e) =>
                              selectedIds.has(e.id),
                            );
                            el.indeterminate = someSelected && !allSelected;
                          }
                        }}
                        onChange={(ev) => {
                          ev.stopPropagation();
                          if (ev.target.checked) {
                            const toAdd = filteredEarnings
                              .slice(0, MAX_BULK_SELECTION)
                              .map((e) => e.id);
                            if (filteredEarnings.length > MAX_BULK_SELECTION) {
                              toast.error(
                                `Max ${MAX_BULK_SELECTION} at a time — selected first ${MAX_BULK_SELECTION}`,
                              );
                            }
                            setSelectedIds(new Set(toAdd));
                          } else {
                            setSelectedIds(new Set());
                          }
                        }}
                        onClick={(ev) => ev.stopPropagation()}
                        className="w-3.5 h-3.5 rounded border-themed accent-blue-600 cursor-pointer"
                        title="Select all visible"
                      />
                    </th>
                  )}
                  <th className="text-center px-2 py-3 text-xs text-themed-dim font-medium w-8"></th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Date</th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Video</th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Campaign</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Views</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Base</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Tier / Bonus</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Total</th>
                  <th className="text-center px-4 py-3 text-xs text-themed-dim font-medium">Links</th>
                  <th className="text-center px-2 py-3 text-xs text-themed-dim font-medium w-10"></th>
                </tr>
              </thead>
              <tbody>
                {filteredEarnings.map((e, i) => {
                  const isOverride = e.isManualOverride;
                  const isEditing = editingOverrideId === e.id;
                  const isSelected = selectedIds.has(e.id);
                  return (
                  <motion.tr
                    key={e.id}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: i * 0.02 }}
                    onClick={() => {
                      if (isSelectMode) {
                        toggleSelected(e.id);
                        return;
                      }
                      router.push(`/posts/${e.scheduledPostId ?? e.id}`);
                    }}
                    className={`border-b border-themed last:border-0 hover:bg-black/3 dark:hover:bg-white/3 transition-all cursor-pointer ${excludedIds.has(e.id) ? "opacity-40 line-through" : ""} ${isSelected ? "bg-blue-500/5" : ""}`}
                  >
                    {isSelectMode && (
                      <td className="px-2 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={(ev) => {
                            ev.stopPropagation();
                            toggleSelected(e.id);
                          }}
                          onClick={(ev) => ev.stopPropagation()}
                          className="w-3.5 h-3.5 rounded border-themed accent-blue-600 cursor-pointer"
                        />
                      </td>
                    )}
                    <td className="px-2 py-3 text-center">
                      <input
                        type="checkbox"
                        checked={!excludedIds.has(e.id)}
                        onChange={(ev) => { ev.stopPropagation(); toggleExclude(e.id); }}
                        onClick={(ev) => ev.stopPropagation()}
                        className="w-3.5 h-3.5 rounded border-themed accent-blue-600 cursor-pointer"
                        title={excludedIds.has(e.id) ? "Include in earnings" : "Exclude from earnings"}
                      />
                    </td>
                    <td className="px-4 py-3 text-themed-muted whitespace-nowrap">
                      {dayjs(e.postedAt).format("MMM D, YYYY")}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <VideoIcon className="w-3.5 h-3.5 text-blue-500/70 shrink-0" />
                        <span className="text-themed truncate max-w-[180px] hover:text-blue-500 transition-colors">{e.description}</span>
                        {isOverride && (
                          <Badge variant="default" className="!py-0 !px-1.5 text-[10px]">
                            Manual
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-themed-muted">{e.campaignName}</td>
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
                        <span className="text-themed-dim">Manual</span>
                      ) : e.bonus > 0 ? (
                        <span className="text-emerald-400">
                          {fmtMoney(e.bonus)}
                          {e.tier && <span className="text-xs text-themed-dim ml-1">({e.tier})</span>}
                        </span>
                      ) : (
                        <span className="text-themed-dim">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-themed">{fmtMoney(e.totalEarned)}</td>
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
                    <td className="px-2 py-3 text-center relative">
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setEditingOverrideId(isEditing ? null : e.id);
                        }}
                        className={`p-1.5 rounded-lg transition-colors ${
                          isEditing
                            ? "bg-blue-500/15 text-blue-500"
                            : "text-themed-dim hover:text-themed hover:bg-black/5 dark:hover:bg-white/5"
                        }`}
                        title="Edit earned amount"
                        aria-label="Edit earned amount"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <AnimatePresence>
                        {isEditing && (
                          <OverrideEditPopover
                            initialAmount={e.totalEarned}
                            isManualOverride={isOverride}
                            onApply={(amount) => applyRowOverride(e.id, amount)}
                            onReset={() => applyRowOverride(e.id, null)}
                            onClose={() => setEditingOverrideId(null)}
                          />
                        )}
                      </AnimatePresence>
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

      {/* Floating bulk override action bar */}
      <AnimatePresence>
        {isSelectMode && (
          <BulkOverrideBar
            selectedCount={selectedIds.size}
            maxSelection={MAX_BULK_SELECTION}
            onApply={(amount) => applyBulkOverride(amount)}
            onReset={() => applyBulkOverride(null)}
            onCancel={exitSelectMode}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
