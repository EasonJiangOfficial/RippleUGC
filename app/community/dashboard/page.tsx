"use client";

/**
 * Community LEADER dashboard — the redesigned, design-forward layout. Metrics
 * only (no payments / pay-cycles / posting / approval UI). Strong top-to-bottom
 * hierarchy rather than a flat grid of identical cards:
 *
 *   Header (name · members · 30d/90d window · refresh)
 *   → Hero KPI row (visual 16, eager, recharts-free)
 *   → Trends · Creators · Campaigns · Content (the 16 visuals, lazy recharts)
 *   → the ONE combined all-time leaderboard (shared CreatorLeaderboard:
 *     Top-5 cards ↔ all-creators medal rows, payload-fed)
 *   → members table (KEPT — it carries management functions the leaderboard
 *     never will: the "View as" action, earnings + brand columns)
 *
 * Earnings shown here are read-only METRICS (leader path only). The 16-visual
 * payload is the foundation `CommunityDashboardData` shape (hero + 4 bundles).
 * See docs/plans/community-dashboard.md.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  Users,
  ArrowUpDown,
  RefreshCw,
  AlertOctagon,
  Building2,
  Megaphone,
  Eye as EyeIcon,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { CreatorLeaderboard } from "@/components/leaderboard/CreatorLeaderboard";
import type {
  CommunityLeaderboardEntry,
  CommunityMemberRowWithEarnings,
} from "@/lib/community/types";
import type {
  HeroKpis,
  TrendsData,
  CreatorsHealthData,
  CampaignsData,
  ContentData,
  DashboardWindow,
} from "@/lib/community/dashboard-types";
import { AlertNotificationStrip } from "@/components/alerts/AlertNotificationStrip";
import { HeroKpiRow } from "./charts/HeroKpiRow";

/** Full dashboard payload (the foundation shape + retained legacy table keys). */
interface DashboardData {
  communityName: string;
  window: DashboardWindow;
  hero: HeroKpis;
  trends: TrendsData;
  creators: CreatorsHealthData;
  campaigns: CampaignsData;
  content: ContentData;
  members: CommunityMemberRowWithEarnings[];
  /** All-time views ranking (money-free), FULL roster; rows carry @handles. */
  leaderboard: CommunityLeaderboardEntry[];
}

const DashboardCharts = dynamic(() => import("./charts/DashboardCharts"), {
  ssr: false,
  loading: () => (
    <div className="space-y-5">
      <div className="chart-card skeleton-shimmer h-[372px]" />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="chart-card skeleton-shimmer h-[292px]" />
        ))}
      </div>
    </div>
  ),
});

type SortKey =
  | "name"
  | "videoCount"
  | "totalViews"
  | "brandCount"
  | "campaignCount"
  | "totalEarnings";
type SortDir = "asc" | "desc";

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
  const [window, setWindow] = useState<DashboardWindow>("30d");
  const [sortKey, setSortKey] = useState<SortKey>("totalViews");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [viewingAs, setViewingAs] = useState<string | null>(null);
  // Monotonic request id so a slow earlier window fetch can't overwrite a newer
  // one (rapid 30d↔90d toggling): only the latest request applies its result.
  const requestIdRef = useRef(0);

  const fetchData = useCallback(async (w: DashboardWindow) => {
    const reqId = ++requestIdRef.current;
    setIsLoading(true);
    try {
      const res = await fetch(`/api/community/dashboard?window=${w}`);
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json: DashboardData = await res.json();
      if (reqId !== requestIdRef.current) return; // superseded by a newer toggle
      setData(json);
      setError("");
    } catch (err: unknown) {
      if (reqId !== requestIdRef.current) return; // stale failure — ignore
      setError(err instanceof Error ? err.message : "Failed to load dashboard");
    } finally {
      if (reqId === requestIdRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData(window);
  }, [fetchData, window]);

  const viewAs = useCallback(
    async (creatorId: string) => {
      setViewingAs(creatorId);
      try {
        const res = await fetch(`/api/community/impersonate/${creatorId}`, {
          method: "POST",
        });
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
          err instanceof Error
            ? err.message
            : "Could not start view-as session",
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
        case "campaignCount":
          cmp = a.campaignCount - b.campaignCount;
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
          <Button
            variant="primary"
            size="sm"
            className="mt-4"
            onClick={() => fetchData(window)}
          >
            <RefreshCw className="h-4 w-4 mr-2" />
            Retry
          </Button>
        </GlassCard>
      </div>
    );
  }

  // Only blank to the skeleton on the FIRST load (no data yet). A window-toggle
  // or Refresh refetch keeps the current dashboard on screen (Refresh button
  // spins, trend toggle dims) so the page doesn't flash to skeleton each time.
  if (!data) {
    return <DashboardSkeleton />;
  }

  return (
    <div className="space-y-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-blue-600 dark:text-blue-400">
            Community analytics
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold leading-[1.05] tracking-tight text-themed">
            {data.communityName}{" "}
            <span className="font-display italic text-blue-600 dark:text-blue-400">
              community
            </span>
          </h1>
          <p className="mt-1.5 text-sm text-themed-muted">
            {data.hero.totalMembers} member
            {data.hero.totalMembers !== 1 ? "s" : ""} across all their brands and
            campaigns
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="border border-themed"
          onClick={() => fetchData(window)}
          disabled={isLoading}
        >
          <RefreshCw
            className={`h-4 w-4 mr-2 ${isLoading ? "animate-spin" : ""}`}
          />
          {isLoading ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      {/* Creator trend alerts — renders ONLY when unread alerts exist; fetch
          failures are silent (alerts are secondary to the dashboard).
          MONEY-FREE: community alert rows carry no pay data. */}
      <AlertNotificationStrip variant="community" />

      {/* Hero KPI row (visual 16) — eager, recharts-free. */}
      <HeroKpiRow hero={data.hero} />

      {/* The 16 visuals — lazy recharts bundle. The 30d/90d toggle lives on the
          Trends heading inside this module (it scopes the trend series only). */}
      <DashboardCharts
        trends={data.trends}
        creators={data.creators}
        campaigns={data.campaigns}
        content={data.content}
        window={window}
        onWindowChange={setWindow}
        isRefreshing={isLoading}
      />

      {/* The ONE combined all-time leaderboard (shared with the brand
          dashboard) — Top-5 cards (default) ↔ all-creators medal rows, fed
          from the payload (no extra fetch); Most Views / Most Videos is a
          client-side re-sort over the FULL roster. Cards/rows start "View as". */}
      <CreatorLeaderboard
        entries={data.leaderboard}
        showAllCreatorsView
        onSelect={viewAs}
      />

      {/* Members table — KEPT alongside the leaderboard: it is a MANAGEMENT
          surface, not a ranking duplicate (the "View as" action, earnings,
          brand/campaign columns live here). */}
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
              {data.members.length} member
              {data.members.length !== 1 ? "s" : ""}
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
              <table className="w-full min-w-[860px]">
                <thead>
                  <tr className="border-b border-themed">
                    <SortableHeader
                      label="Member"
                      sortKey="name"
                      currentKey={sortKey}
                      currentDir={sortDir}
                      onClick={toggleSort}
                    />
                    <SortableHeader
                      label="Videos"
                      sortKey="videoCount"
                      currentKey={sortKey}
                      currentDir={sortDir}
                      onClick={toggleSort}
                    />
                    <SortableHeader
                      label="Views"
                      sortKey="totalViews"
                      currentKey={sortKey}
                      currentDir={sortDir}
                      onClick={toggleSort}
                    />
                    <SortableHeader
                      label="Campaigns"
                      sortKey="campaignCount"
                      currentKey={sortKey}
                      currentDir={sortDir}
                      onClick={toggleSort}
                    />
                    <SortableHeader
                      label="Brands"
                      sortKey="brandCount"
                      currentKey={sortKey}
                      currentDir={sortDir}
                      onClick={toggleSort}
                    />
                    <SortableHeader
                      label="Earnings"
                      sortKey="totalEarnings"
                      currentKey={sortKey}
                      currentDir={sortDir}
                      onClick={toggleSort}
                    />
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
                      <td className="px-4 py-3 text-sm text-themed-muted nums">
                        {m.videoCount.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted nums">
                        {m.totalViews.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted">
                        <span
                          className="inline-flex items-center gap-1.5"
                          title={m.campaigns.join(", ")}
                        >
                          <Megaphone className="h-3.5 w-3.5 text-themed-dim" />
                          {m.campaignCount}
                        </span>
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
                      <td className="px-4 py-3 text-sm font-medium text-themed nums">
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

/**
 * On-brand loading state: a structural skeleton that mirrors the real layout
 * (header → hero KPI row → lead chart → 3-up grid → table) so the page doesn't
 * jump on hydrate. Uses the shared `.skeleton-shimmer` sweep + `.chart-card`
 * elevation for consistency with the loaded view.
 */
function DashboardSkeleton() {
  return (
    <div className="space-y-10" aria-busy="true" aria-label="Loading dashboard">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <div className="skeleton-shimmer h-7 w-64 rounded-lg bg-[var(--surface-secondary)]" />
          <div className="skeleton-shimmer h-4 w-44 rounded bg-[var(--surface-secondary)]" />
        </div>
        <div className="skeleton-shimmer h-9 w-40 rounded-lg bg-[var(--surface-secondary)]" />
      </div>

      {/* Hero KPI row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="chart-card skeleton-shimmer h-[148px]" />
        ))}
      </div>

      {/* Lead chart + 3-up */}
      <div className="space-y-5">
        <div className="chart-card skeleton-shimmer h-[372px]" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="chart-card skeleton-shimmer h-[292px]" />
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="chart-card skeleton-shimmer h-[320px]" />
    </div>
  );
}
