"use client";

/**
 * Brand ANALYTICS dashboard — the full, design-forward analytics surface, ported
 * from the community-leader dashboard (app/community/dashboard/page.tsx) and
 * scoped to THIS brand's creators, WITH money.
 *
 *   Header (brand name · creators · 30d/90d window · refresh · Payouts link)
 *   → Hero KPI row (Creators · Videos · Views · Spent — visual 16, eager)
 *   → Trends · Creators · Campaigns · Content (the 16 visuals, lazy recharts)
 *   → top-5 all-time card leaderboard (shared TopFiveLeaderboard, metric-only)
 *   → Creators table (videos · views · campaigns · earnings)
 *
 * The chart sections are the SAME data-driven components the community dashboard
 * renders — imported directly from `app/community/dashboard/charts` (no chart
 * code duplicated). The payload comes from `/api/brand/dashboard`, which shares
 * the org-agnostic aggregation core with the community route. Earnings here are
 * the brand's accrued SPEND on its creators (brands pay creators) — they link
 * out to the existing payouts surface at `/brand/payments`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  Users,
  ArrowUpDown,
  RefreshCw,
  AlertOctagon,
  Megaphone,
  DollarSign,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  TopFiveLeaderboard,
  TOP_FIVE_SOURCE_ROWS,
} from "@/components/leaderboard/TopFiveLeaderboard";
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
  TopVideosPage,
  TopCreatorsPage,
} from "@/lib/community/dashboard-types";
import { BrandOverviewSection } from "./BrandOverviewSection";
import { BrandTopVideos } from "./BrandTopVideosSection";
import type { FetchTopVideos } from "./BrandTopVideosSection";
import { CostPerDownloadTile } from "./CostPerDownloadTile";
import { TopCreatorsSection } from "./TopCreatorsSection";
import type { FetchTopCreators } from "./TopCreatorsSection";
import { LatestPostsSection } from "./LatestPostsSection";

/** Full brand dashboard payload (same shape as the community dashboard). */
interface DashboardData {
  communityName: string; // the brand's display name (shared payload key)
  window: DashboardWindow;
  hero: HeroKpis;
  trends: TrendsData;
  creators: CreatorsHealthData;
  campaigns: CampaignsData;
  content: ContentData;
  members: CommunityMemberRowWithEarnings[]; // the brand's creators
  /** All-time views ranking (money-free); top rows carry @handles. */
  leaderboard: CommunityLeaderboardEntry[];
}

const DashboardCharts = dynamic(
  () => import("@/app/community/dashboard/charts/DashboardCharts"),
  {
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
  },
);

// Creator-share donut band (Top 10 + Others by creator) — lazy like the other
// recharts bundles. Self-contained: it fetches /api/brand/creator-shares
// itself, so the page passes no props and the dashboard payload is untouched.
const CreatorShareSection = dynamic(() => import("./CreatorShareSection"), {
  ssr: false,
  loading: () => (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="chart-card skeleton-shimmer h-[320px]" />
      ))}
    </div>
  ),
});

type SortKey =
  | "name"
  | "videoCount"
  | "totalViews"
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

export default function BrandDashboardPage() {
  const router = useRouter();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [window, setWindow] = useState<DashboardWindow>("30d");
  const [sortKey, setSortKey] = useState<SortKey>("totalViews");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  // Monotonic request id so a slow earlier window fetch can't overwrite a newer
  // one (rapid 30d↔90d toggling): only the latest request applies its result.
  const requestIdRef = useRef(0);
  // Where the latest mousedown landed on a creators-table row — lets the
  // row-click handler tell a plain click from the click that ENDS a
  // text-selection drag (the browser clears the old selection on mousedown,
  // so onClick's getSelection() alone reads empty — Bugbot).
  const pressOriginRef = useRef<{ x: number; y: number } | null>(null);

  const fetchData = useCallback(async (w: DashboardWindow) => {
    const reqId = ++requestIdRef.current;
    setIsLoading(true);
    try {
      const res = await fetch(`/api/brand/dashboard?window=${w}`);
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

  // Top-Videos control fetcher — drives the Content band's range tabs + "Show
  // more" pagination off the focused `/api/brand/top-videos` endpoint (NOT a full
  // dashboard refetch). Brand-scoped server-side; throws on a non-2xx so the
  // ContentSection control surfaces a retry.
  const fetchTopVideos = useCallback<FetchTopVideos>(async (args) => {
    const params = new URLSearchParams({
      range: args.range,
      offset: String(args.offset),
      sort: args.sort,
    });
    if (args.range === "custom") {
      if (args.start) params.set("start", args.start);
      if (args.end) params.set("end", args.end);
    }
    const res = await fetch(`/api/brand/top-videos?${params.toString()}`);
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: "Request failed" }));
      throw new Error(body.error ?? `HTTP ${res.status}`);
    }
    return (await res.json()) as TopVideosPage;
  }, []);

  // Top-Creators control fetcher — drives the Top Creators section's range tabs
  // + "Show more" pagination off the focused `/api/brand/top-creators` endpoint.
  // Brand-scoped server-side; throws on a non-2xx so the section surfaces a retry.
  const fetchTopCreators = useCallback<FetchTopCreators>(async (args) => {
    const params = new URLSearchParams({
      range: args.range,
      offset: String(args.offset),
    });
    if (args.range === "custom") {
      if (args.start) params.set("start", args.start);
      if (args.end) params.set("end", args.end);
    }
    const res = await fetch(`/api/brand/top-creators?${params.toString()}`);
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: "Request failed" }));
      throw new Error(body.error ?? `HTTP ${res.status}`);
    }
    return (await res.json()) as TopCreatorsPage;
  }, []);

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  const sortedCreators = useMemo(() => {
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
  // or Refresh refetch keeps the current dashboard on screen.
  if (!data) {
    return <DashboardSkeleton />;
  }

  return (
    <div className="space-y-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-blue-600 dark:text-blue-400">
            Brand analytics
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold leading-[1.05] tracking-tight text-themed">
            {data.communityName}{" "}
            <span className="font-display italic text-blue-600 dark:text-blue-400">
              analytics
            </span>
          </h1>
          <p className="mt-1.5 text-sm text-themed-muted">
            {data.hero.totalMembers} creator
            {data.hero.totalMembers !== 1 ? "s" : ""} on your campaign
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/brand/payments">
            <Button variant="ghost" size="sm" className="border border-themed">
              <DollarSign className="h-4 w-4 mr-2" />
              Payouts
            </Button>
          </Link>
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
      </div>

      {/* Range-filterable OVERVIEW band (replaces the fixed all-time
          HeroKpiRow on the BRAND page only — community hero untouched).
          Owns its own /api/brand/overview fetch + the "All time · Day · Week ·
          Month · Cycle ▾ · Custom" selector; tiles (Videos · Views · Audience ·
          Payouts · CPM) carry per-platform IG/TT/YT chips and the CPM
          recomputes from the RANGED paid ÷ views (owner: "make them ALL
          changeable by time: days, weeks, months, custom, CYCLES"). */}
      <BrandOverviewSection />

      {/* Cost-per-download tile — Total Paid ÷ downloads for the period being
          viewed. BOTH sides are summed over the SAME calendar months the active
          30d/90d window covers (paid + downloads per calendar month, server-
          computed), so the ratio is period-coherent — not trailing-day paid over
          calendar-month downloads. Brand-scoped; the tile reads its own paid +
          downloads from /api/brand/monthly-downloads. Graceful "—" / "add
          downloads" when none entered. */}
      <CostPerDownloadTile window={window} />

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
        variant="brand"
      />

      {/* Creator-share donuts — who drives videos / per-platform views /
          engagement (Top 10 creators + Others), directly below the Content
          band. All-time by design (matches the reference); brand-scoped
          server-side. */}
      <CreatorShareSection />

      {/* All-time top-5 creator CARD leaderboard — the brand's leaderboard
          visual, shared with the community surfaces. Metric-only (views /
          videos, client-side re-sort): the reference shows no money here —
          spend lives in the creators table + /brand/payments. Cards open the
          creator's detail page. */}
      <TopFiveLeaderboard
        entries={data.leaderboard.slice(0, TOP_FIVE_SOURCE_ROWS)}
        onSelect={(creatorId) => router.push(`/brand/creators/${creatorId}`)}
      />

      {/* Top Videos + Top Creators — SIDE-BY-SIDE at half width with compact
          rows (owner request). Both own their Day/Week/Month/Custom range tabs
          + "Show more" pagination; they stack on smaller screens. items-start
          keeps each card its natural height (ranges change row counts). */}
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
        <BrandTopVideos
          initialVideos={data.content.topVideos}
          fetchTopVideos={fetchTopVideos}
        />
        <TopCreatorsSection fetchTopCreators={fetchTopCreators} />
      </div>

      {/* Latest Posts — the brand's newest posts (postedAt desc), NOT de-duped:
          IG + TikTok copies are separate rows by design. Self-contained — owns
          its own /api/brand/latest-posts fetch + "View All"/Show-more cursor. */}
      <LatestPostsSection />

      {/* Creators table (videos · views · campaigns · earnings). The community
          dashboard adds a "Brands" column, but a brand dashboard is scoped to
          THIS brand alone, so that column would always read 1 — it's omitted. */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut", delay: 0.1 }}
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Users className="h-5 w-5 text-blue-500 dark:text-blue-400" />
            <h2 className="text-base font-semibold text-themed">Creators</h2>
            <Badge variant="glass" className="ml-auto">
              {data.members.length} creator
              {data.members.length !== 1 ? "s" : ""}
            </Badge>
          </div>

          {sortedCreators.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Users className="h-10 w-10 text-themed-dim mb-3" />
              <p className="text-sm text-themed-muted">
                No creators yet. Creators who join your campaigns appear here
                automatically.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto -mx-6">
              <table className="w-full min-w-[720px]">
                <thead>
                  <tr className="border-b border-themed">
                    <SortableHeader
                      label="Creator"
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
                      label="Earnings"
                      sortKey="totalEarnings"
                      currentKey={sortKey}
                      currentDir={sortDir}
                      onClick={toggleSort}
                    />
                  </tr>
                </thead>
                <tbody>
                  {sortedCreators.map((m) => (
                    <tr
                      key={m.creatorId}
                      // Whole row → the creator's detail page (pointer
                      // convenience). The name stays a real <Link> for keyboard
                      // nav / cmd-click new-tab, so we don't add role/tabIndex
                      // here (avoids a redundant second tab stop). Only a PLAIN
                      // left-click navigates — modifier clicks (new-tab intent)
                      // and press-drag-release (text selection, detected via
                      // mousedown→click travel) are ignored. NOTE:
                      // `document.getSelection()`, not `window.…` — `window` is
                      // shadowed by the dashboard-window state in this scope.
                      onMouseDown={(e) => {
                        pressOriginRef.current = {
                          x: e.clientX,
                          y: e.clientY,
                        };
                      }}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
                          return;
                        const origin = pressOriginRef.current;
                        if (
                          origin &&
                          (Math.abs(e.clientX - origin.x) > 5 ||
                            Math.abs(e.clientY - origin.y) > 5)
                        ) {
                          return;
                        }
                        if (document.getSelection()?.toString()) return;
                        router.push(`/brand/creators/${m.creatorId}`);
                      }}
                      className="cursor-pointer border-b border-themed last:border-0 hover:bg-[var(--surface-hover)] transition-colors"
                    >
                      <td className="px-4 py-3 text-sm">
                        <div className="flex items-center gap-3">
                          {m.image ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={m.image}
                              alt={m.name ?? "Creator"}
                              className="w-8 h-8 rounded-full object-cover"
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">
                              {(m.name ?? "?")[0]?.toUpperCase()}
                            </div>
                          )}
                          <Link
                            href={`/brand/creators/${m.creatorId}`}
                            onClick={(e) => e.stopPropagation()}
                            className="font-medium text-themed hover:text-blue-600 hover:underline dark:hover:text-blue-400"
                          >
                            {m.name ?? "Unknown Creator"}
                          </Link>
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
                      <td className="px-4 py-3 text-sm font-medium text-themed nums">
                        {formatCurrency(m.totalEarnings)}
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
 * On-brand loading state mirroring the real layout (header → hero KPI row →
 * lead chart → 3-up grid → table) so the page doesn't jump on hydrate.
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
