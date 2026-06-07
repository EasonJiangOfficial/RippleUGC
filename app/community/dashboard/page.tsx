"use client";

/**
 * Community LEADER dashboard. Metrics-only (no payments / pay-cycles / posting /
 * approval UI). Mirrors `app/brand/dashboard/page.tsx` visual style:
 *  - compact stat strip (members, videos, views, aggregate earnings)
 *  - money-free views-over-time + videos-posted charts (lazy-loaded recharts)
 *  - leaderboard with 7d/30d/all window toggle
 *  - sortable members table with click-through to each member's "View as"
 *
 * Earnings shown here are read-only METRICS. See docs/plans/community-feature.md.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  Users,
  Video,
  Eye,
  DollarSign,
  ArrowUpDown,
  RefreshCw,
  AlertOctagon,
  Building2,
  Eye as EyeIcon,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import { CommunityLeaderboard } from "../CommunityLeaderboard";
import type { CommunityMemberRowWithEarnings } from "@/lib/community/types";

const CommunityCharts = dynamic(() => import("./CommunityCharts"), {
  ssr: false,
  loading: () => (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {Array.from({ length: 2 }).map((_, i) => (
        <div
          key={i}
          className="surface-card h-[300px] animate-pulse rounded-xl"
        />
      ))}
    </div>
  ),
});

interface CommunityTimeSeriesPoint {
  date: string;
  views: number;
  videos: number;
}

interface DashboardData {
  communityName: string;
  totalMembers: number;
  totalVideos: number;
  totalViews: number;
  members: CommunityMemberRowWithEarnings[];
  timeSeries: CommunityTimeSeriesPoint[];
}

type SortKey = "name" | "videoCount" | "totalViews" | "brandCount" | "totalEarnings";
type SortDir = "asc" | "desc";

function formatNumber(n: number): string {
  return n.toLocaleString();
}

function formatCurrency(n: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(n);
}

export default function CommunityDashboardPage() {
  const router = useRouter();
  const toast = useToast();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [sortKey, setSortKey] = useState<SortKey>("totalViews");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [viewingAs, setViewingAs] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/community/dashboard");
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json: DashboardData = await res.json();
      setData(json);
      setError("");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load dashboard");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const viewAs = useCallback(
    async (creatorId: string) => {
      setViewingAs(creatorId);
      try {
        const res = await fetch(
          `/api/community/impersonate/${creatorId}`,
          { method: "POST" },
        );
        if (!res.ok) {
          const body = await res
            .json()
            .catch(() => ({ error: "Could not start view-as session" }));
          throw new Error(body.error ?? `HTTP ${res.status}`);
        }
        const body: { redirect?: string } = await res.json();
        router.push(body.redirect ?? "/dashboard");
      } catch (err: unknown) {
        toast.error(
          err instanceof Error ? err.message : "Could not start view-as session",
        );
        setViewingAs(null);
      }
    },
    [router, toast],
  );

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  const sortedMembers = useMemo(() => {
    if (!data) return [];
    return [...data.members].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "name":
          cmp = (a.name ?? "").localeCompare(b.name ?? "");
          break;
        case "videoCount":
          cmp = a.videoCount - b.videoCount;
          break;
        case "totalViews":
          cmp = a.totalViews - b.totalViews;
          break;
        case "brandCount":
          cmp = a.brandCount - b.brandCount;
          break;
        case "totalEarnings":
          cmp = a.totalEarnings - b.totalEarnings;
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [data, sortKey, sortDir]);

  if (error) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <GlassCard className="max-w-md text-center">
          <AlertOctagon className="mx-auto h-10 w-10 text-red-400 mb-3" />
          <h2 className="text-lg font-semibold mb-1 text-themed">
            Could not load dashboard
          </h2>
          <p className="text-themed-muted text-sm">{error}</p>
          <Button variant="primary" size="sm" className="mt-4" onClick={fetchData}>
            <RefreshCw className="h-4 w-4 mr-2" />
            Retry
          </Button>
        </GlassCard>
      </div>
    );
  }

  if (isLoading || !data) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  const totalEarnings = data.members.reduce(
    (sum, m) => sum + m.totalEarnings,
    0,
  );

  const stats = [
    { label: "Members", value: formatNumber(data.totalMembers), icon: Users, color: "text-blue-500" },
    { label: "Videos", value: formatNumber(data.totalVideos), icon: Video, color: "text-violet-500" },
    { label: "Views", value: formatNumber(data.totalViews), icon: Eye, color: "text-cyan-500" },
    { label: "Earnings", value: formatCurrency(totalEarnings), icon: DollarSign, color: "text-emerald-500" },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-themed">
            {data.communityName}{" "}
            <span className="font-display italic text-blue-600 dark:text-blue-400">
              community
            </span>
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
            {data.totalMembers} member{data.totalMembers !== 1 ? "s" : ""} across
            all their brands and campaigns
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="border border-themed"
          onClick={fetchData}
        >
          <RefreshCw className="h-4 w-4 mr-2" />
          Refresh
        </Button>
      </div>

      {/* Stat strip */}
      <div className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-[var(--glass-border)]">
          {stats.map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg font-semibold text-themed tabular-nums">
                    {stat.value}
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Charts */}
      {data.timeSeries.length > 0 && (
        <CommunityCharts series={data.timeSeries} />
      )}

      {/* Leaderboard with window toggle */}
      <CommunityLeaderboard
        apiPath="/api/community/leaderboard"
        onSelect={viewAs}
      />

      {/* Members table */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut", delay: 0.1 }}
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Users className="h-5 w-5 text-blue-500 dark:text-blue-400" />
            <h2 className="text-base font-semibold text-themed">Members</h2>
            <Badge variant="glass" className="ml-auto">
              {data.members.length} member{data.members.length !== 1 ? "s" : ""}
            </Badge>
          </div>

          {sortedMembers.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Users className="h-10 w-10 text-themed-dim mb-3" />
              <p className="text-sm text-themed-muted">
                No members yet. Creators with a campaign under this community
                appear here automatically.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto -mx-6">
              <table className="w-full min-w-[760px]">
                <thead>
                  <tr className="border-b border-themed">
                    <SortableHeader label="Member" sortKey="name" currentKey={sortKey} currentDir={sortDir} onClick={toggleSort} />
                    <SortableHeader label="Videos" sortKey="videoCount" currentKey={sortKey} currentDir={sortDir} onClick={toggleSort} />
                    <SortableHeader label="Views" sortKey="totalViews" currentKey={sortKey} currentDir={sortDir} onClick={toggleSort} />
                    <SortableHeader label="Brands" sortKey="brandCount" currentKey={sortKey} currentDir={sortDir} onClick={toggleSort} />
                    <SortableHeader label="Earnings" sortKey="totalEarnings" currentKey={sortKey} currentDir={sortDir} onClick={toggleSort} />
                    <th className="px-4 py-3 text-right text-xs font-medium text-themed-dim uppercase tracking-wide">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sortedMembers.map((m) => (
                    <tr
                      key={m.creatorId}
                      className="border-b border-themed last:border-0 hover:bg-[var(--surface-hover)] transition-colors"
                    >
                      <td className="px-4 py-3 text-sm">
                        <div className="flex items-center gap-3">
                          {m.image ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={m.image}
                              alt={m.name ?? "Member"}
                              className="w-8 h-8 rounded-full object-cover"
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">
                              {(m.name ?? "?")[0]?.toUpperCase()}
                            </div>
                          )}
                          <span className="font-medium text-themed">
                            {m.name ?? "Unknown Member"}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                        {m.videoCount.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                        {m.totalViews.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted">
                        <span
                          className="inline-flex items-center gap-1.5"
                          title={m.brands.join(", ")}
                        >
                          <Building2 className="h-3.5 w-3.5 text-themed-dim" />
                          {m.brandCount}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm font-medium text-themed tabular-nums">
                        {formatCurrency(m.totalEarnings)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="border border-themed"
                          isLoading={viewingAs === m.creatorId}
                          disabled={viewingAs !== null}
                          onClick={() => viewAs(m.creatorId)}
                        >
                          <EyeIcon className="h-3.5 w-3.5 mr-1.5" />
                          View as
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </GlassCard>
      </motion.div>
    </div>
  );
}

interface SortableHeaderProps {
  label: string;
  sortKey: SortKey;
  currentKey: SortKey;
  currentDir: SortDir;
  onClick: (key: SortKey) => void;
}

function SortableHeader({
  label,
  sortKey,
  currentKey,
  currentDir,
  onClick,
}: SortableHeaderProps) {
  const active = sortKey === currentKey;
  return (
    <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
      <button
        type="button"
        onClick={() => onClick(sortKey)}
        className={`inline-flex items-center gap-1 transition-colors hover:text-themed ${
          active ? "text-themed" : ""
        }`}
      >
        {label}
        <ArrowUpDown
          className={`h-3 w-3 ${active ? "opacity-100" : "opacity-40"}`}
          style={{
            transform: active && currentDir === "asc" ? "scaleY(-1)" : undefined,
          }}
        />
      </button>
    </th>
  );
}
