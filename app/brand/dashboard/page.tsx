"use client";

/**
 * Brand ANALYTICS dashboard — the full, design-forward analytics surface, ported
 * from the community-leader dashboard (app/community/dashboard/page.tsx) and
 * scoped to THIS brand's creators, WITH money.
 *
 *   Header (brand name · creators · 30d/90d window · refresh · Payouts link)
 *   → Hero KPI row (Creators · Videos · Views · Spent — visual 16, eager)
 *   → Trends · Creators · Campaigns · Content (the 16 visuals, lazy recharts)
 *   → the ONE combined creator leaderboard (shared CreatorLeaderboard: Top-5
 *     cards ↔ all-creators medal rows, metric-only — it replaced the bottom
 *     creators table)
 *   → Top Videos + Top Creators side by side (range tabs, click-throughs to
 *     the live post / the creator's platform profile)
 *
 * The chart sections are the SAME data-driven components the community dashboard
 * renders — imported directly from `app/community/dashboard/charts` (no chart
 * code duplicated). The payload comes from `/api/brand/dashboard`, which shares
 * the org-agnostic aggregation core with the community route. Per-creator spend
 * lives on the existing payouts surfaces (`/brand/payments`, `/brand/creators`)
 * — the leaderboard stays money-free by type.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RefreshCw, AlertOctagon, DollarSign } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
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
  TopVideosPage,
  TopCreatorsPage,
} from "@/lib/community/dashboard-types";
import { AlertNotificationStrip } from "@/components/alerts/AlertNotificationStrip";
import { BrandOverviewSection } from "./BrandOverviewSection";
import { BrandTopVideos } from "./BrandTopVideosSection";
import type { FetchTopVideos } from "./BrandTopVideosSection";
import { BrandTopCreators } from "./BrandTopCreatorsSection";
import type { FetchTopCreators } from "./BrandTopCreatorsSection";
import { CostPerDownloadTile } from "./CostPerDownloadTile";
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
  /** All-time views ranking (money-free), FULL roster; rows carry @handles. */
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

export default function BrandDashboardPage() {
  const router = useRouter();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [window, setWindow] = useState<DashboardWindow>("30d");
  // Monotonic request id so a slow earlier window fetch can't overwrite a newer
  // one (rapid 30d↔90d toggling): only the latest request applies its result.
  const requestIdRef = useRef(0);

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

  // Top-Creators fetcher — same contract against the focused
  // `/api/brand/top-creators` endpoint (brand-scoped server-side, #244).
  // `limit=5` keeps the half-width card at the owner-requested top-5 page
  // size; "Show more" appends the next five via the server cursor.
  const fetchTopCreators = useCallback<FetchTopCreators>(async (args) => {
    const params = new URLSearchParams({
      range: args.range,
      offset: String(args.offset),
      limit: "5",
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

      {/* Creator trend alerts — renders ONLY when unread alerts exist; fetch
          failures are silent (alerts are secondary to the dashboard). */}
      <AlertNotificationStrip variant="brand" />

      {/* OVERVIEW band: the range-filterable hero tiles + the cost-per-download
          strip, grouped at the section's internal rhythm (space-y-4) so the CPD
          tile reads as the band's full-width summary row instead of an orphan
          band floating between Overview and the charts.

          - BrandOverviewSection (replaces the fixed all-time HeroKpiRow on the
            BRAND page only — community hero untouched) owns its own
            /api/brand/overview fetch + the "All time · Day · Week · Month ·
            Cycle ▾ · Custom" selector; tiles (Videos · Views · Audience ·
            Payouts) carry per-platform IG/TT/YT (+FB when non-zero) chips.
          - CostPerDownloadTile — Total Paid ÷ downloads for the period being
            viewed. BOTH sides are summed over the SAME calendar months the
            active 30d/90d window covers (paid + downloads per calendar month,
            server-computed), so the ratio is period-coherent. Brand-scoped;
            reads its own paid + downloads from /api/brand/monthly-downloads.
            Graceful "—" / "add downloads" when none entered. */}
      <div className="space-y-4">
        <BrandOverviewSection />
        <CostPerDownloadTile window={window} />
      </div>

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

      {/* The ONE combined creator leaderboard — Top-5 cards (default) ↔
          all-creators medal rows, with the Most Views / Most Videos toggle
          (client-side re-sort over the FULL roster payload). It replaced the
          separate Top Creators section and the bottom creators table. Metric-
          only: no money here — spend lives in /brand/payments + the creators
          page. Cards/rows open the creator's detail page. */}
      <CreatorLeaderboard
        entries={data.leaderboard}
        showAllCreatorsView
        onSelect={(creatorId) => router.push(`/brand/creators/${creatorId}`)}
      />

      {/* Top Videos + Top Creators — side by side >=lg, stacked on mobile
          (owner: "you use to have the top creators next to the top videos...
          just like the Top videos"). Each card owns its own Day/Week/Month/
          All/Custom range tabs + "Show more" pagination; Top Creators ranks
          by in-range views over the same brand-scoped post set and links
          each handle chip to the creator's profile on that platform. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <BrandTopVideos
          initialVideos={data.content.topVideos}
          fetchTopVideos={fetchTopVideos}
          // Self-heal expired CDN thumbnails through the brand-lens route
          // (one-shot onError swap inside PostThumbnail — B4).
          thumbnailHealUrl={(postId) =>
            `/api/brand/posts/${encodeURIComponent(postId)}/thumbnail`
          }
        />
        <BrandTopCreators fetchTopCreators={fetchTopCreators} />
      </div>

      {/* Latest Posts — the brand's newest posts (postedAt desc), NOT de-duped:
          IG + TikTok copies are separate rows by design. Self-contained — owns
          its own /api/brand/latest-posts fetch + "View All"/Show-more cursor.
          (The old bottom creators TABLE folded into the leaderboard's
          all-creators view above; per-creator earnings live on /brand/payments
          and /brand/creators.) */}
      <LatestPostsSection
        thumbnailHealUrl={(postId) =>
          `/api/brand/posts/${encodeURIComponent(postId)}/thumbnail`
        }
      />
    </div>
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
