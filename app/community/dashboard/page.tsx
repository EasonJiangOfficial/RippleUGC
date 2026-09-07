"use client";

/**
 * Community LEADER dashboard — the redesigned, design-forward layout, at
 * BRAND-PARITY (owner: "bring all the metrics from the brand side over that
 * would make sense, that includes changes to some of the ui"). Metrics only;
 * the page-level structure mirrors app/brand/dashboard/page.tsx with every
 * money band skipped (the community lens is MONEY-FREE for ported metrics):
 *
 *   Header (name · members · refresh)
 *   → Overview band (shared BrandOverviewSection, variant="community":
 *     Members · Videos · Views · Audience · Payouts tiles, range-filterable —
 *     no Cycle tab; fetches the leader-gated /api/community/overview, whose
 *     payouts total is the leader-only "earned by members" figure)
 *   → Trends · Creators · Content (the shared chart sections, with the
 *     month-grid posting calendar + engagement-rate graph + platform-mix
 *     Content band, exactly like the brand side)
 *   → Creator-share donuts (who drives the numbers — Top 10 + Others)
 *   → the ONE combined leaderboard (shared CreatorLeaderboard), scoped by the
 *     Overview selector
 *   → Top Videos + Latest Posts — two smaller blocks side by side (>=lg),
 *     mirroring the brand dashboard's Top Videos / Top Creators pairing
 *     (Top Videos: interactive Day/Week/Month/Custom tabs + Show more;
 *     Latest Posts: newest member posts, cursor-paginated)
 *
 * REMOVED on owner request: the Brand-breakdown card (inside the Campaigns
 * band — "this doesn't make sense") and the bottom Members table (the unified
 * leaderboard already covers every member; its "View as" action now lives on
 * the leaderboard cards/rows as the explicit `onViewAs` control, beside the
 * primary click that opens the member's detail page — the same pair of
 * affordances the brand dashboard's leaderboard offers).
 *
 * The Campaigns band itself (community-only "Program performance" / per-
 * campaign views ranking) was REMOVED ENTIRELY on owner request 2026-07-17
 * ("there are multiple campaigns that a creator in the community is linked
 * to. Not just one campaign.") — see charts/DashboardCharts.tsx.
 *
 * Earnings shown here (Trends band, campaign leaderboard) are pre-existing
 * read-only METRICS (leader path only). The 16-visual payload is the
 * foundation `CommunityDashboardData` shape. See
 * docs/plans/community-dashboard.md.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { RefreshCw, AlertOctagon } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { StudentViewLauncher } from "@/components/community/StudentViewLauncher";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { WindowedCreatorLeaderboard } from "@/components/leaderboard/WindowedCreatorLeaderboard";
import type { CommunityLeaderboardEntry } from "@/lib/community/types";
import type {
  HeroKpis,
  TrendsData,
  CreatorsHealthData,
  ContentData,
  DashboardWindow,
  TopVideosPage,
  DashboardCampaignOption,
} from "@/lib/community/dashboard-types";
import {
  DEFAULT_OVERVIEW_PERIOD,
  type OverviewPeriod,
} from "@/lib/brand/overview-period";
import { AlertNotificationStrip } from "@/components/alerts/AlertNotificationStrip";
import { CreatorRemindersDueCard } from "@/components/org/CreatorRemindersDueCard";
import { CommunityRoadmapOverview } from "@/components/community/CommunityRoadmapOverview";
import { EditorProductivitySection } from "@/components/community/EditorProductivitySection";
import { BrandOverviewSection } from "@/app/brand/dashboard/BrandOverviewSection";
import { BrandTopVideos } from "@/app/brand/dashboard/BrandTopVideosSection";
import type { FetchTopVideos } from "@/app/brand/dashboard/BrandTopVideosSection";
import { LatestPostsSection } from "@/app/brand/dashboard/LatestPostsSection";
import type { FetchLatestPosts } from "@/app/brand/dashboard/LatestPostsSection";
import { headingSuffix } from "@/lib/org/heading";

/** Full dashboard payload (the foundation shape; `hero` feeds the header). */
interface DashboardData {
  communityName: string;
  window: DashboardWindow;
  hero: HeroKpis;
  trends: TrendsData;
  creators: CreatorsHealthData;
  // No `campaigns` field: the community API omits the bundle entirely (the
  // per-campaign aggregation never runs for community — see
  // lib/dashboard/org-dashboard.ts). The shared `DashboardCharts` component's
  // `campaigns` prop is optional for exactly this reason.
  content: ContentData;
  /** All-time views ranking (money-free), FULL roster. Rows carry `accounts`
   *  in the PAYLOAD; no leaderboard view renders the @handles. */
  leaderboard: CommunityLeaderboardEntry[];
  hiddenBlocks?: string[];
}

const DashboardCharts = dynamic(() => import("./charts/DashboardCharts"), {
  ssr: false,
  loading: () => (
    <div className="space-y-5" aria-busy="true" aria-label="Loading charts">
      <div className="chart-card h-[372px] bg-[var(--surface-secondary)]" />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="chart-card h-[292px] bg-[var(--surface-secondary)]" />
        ))}
      </div>
    </div>
  ),
});

// Creator-share donut band (Top 10 + Others by creator) — lazy like the other
// recharts bundles. Self-contained: it fetches /api/community/creator-shares
// itself with the Overview period, so the dashboard payload is untouched.
// Shared with the brand dashboard.
const CreatorShareSection = dynamic(
  () => import("@/app/brand/dashboard/CreatorShareSection"),
  {
    ssr: false,
    loading: () => (
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="chart-card h-[320px] bg-[var(--surface-secondary)]" />
        ))}
      </div>
    ),
  },
);

export default function CommunityDashboardPage() {
  const router = useRouter();
  const toast = useToast();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  // Bumped after a manual refresh so the independently-fetching sections
  // (Overview band, creator shares, leaderboard, top videos, latest posts)
  // remount + re-pull their own endpoints — i.e. behave like a page reload,
  // instead of showing stale data until the user actually reloads.
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [window, setWindow] = useState<DashboardWindow>("30d");
  const [period, setPeriod] = useState<OverviewPeriod>(
    DEFAULT_OVERVIEW_PERIOD,
  );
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
      const json = await safeJson<DashboardData>(res);
      if (reqId !== requestIdRef.current) return; // superseded by a newer toggle
      if (json === null) throw new Error("Dashboard API returned an empty/invalid body");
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

  // Manual refresh: actually re-SYNC every member's connected accounts from the
  // platforms (POST /api/community/refresh), THEN re-fetch the aggregation so
  // the dashboard shows fresh numbers. Before this, the button only refetched
  // cached data — members' views never updated.
  const handleRefresh = useCallback(async () => {
    if (isRefreshing || isLoading) return;
    setIsRefreshing(true);
    try {
      const res = await fetch("/api/community/refresh", { method: "POST" });
      const body = await res.json().catch(() => ({}) as Record<string, unknown>);
      if (res.status === 429) {
        toast.error(
          (body.error as string) ??
            "Daily refresh limit reached. Try again tomorrow.",
        );
      } else if (!res.ok) {
        toast.error((body.error as string) ?? "Refresh failed. Please try again.");
      } else if (Array.isArray(body.syncErrors) && body.syncErrors.length > 0) {
        toast.error(
          `Refreshed, but ${body.syncErrors.length} account(s) had sync issues.`,
        );
      } else {
        toast.success("Views refreshed.");
      }
    } catch {
      toast.error("Refresh failed. Please try again.");
    } finally {
      setIsRefreshing(false);
      await fetchData(window);
      // Remount the self-fetching sections so they re-pull the freshly-synced
      // numbers without a manual page reload.
      setRefreshNonce((n) => n + 1);
    }
  }, [isRefreshing, isLoading, toast, fetchData, window]);

  const viewAs = useCallback(
    async (creatorId: string) => {
      // One impersonation at a time — a second click while a session is being
      // minted is a no-op (the removed Members table used to disable its
      // buttons for this; the leaderboard rows delegate the guard here).
      if (viewingAs !== null) return;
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
    [router, toast, viewingAs],
  );

  // Top-Videos control fetcher — drives the Content band's range tabs + "Show
  // more" pagination off the focused `/api/community/top-videos` endpoint (NOT
  // a full dashboard refetch). Community-scoped server-side; throws on a
  // non-2xx so the Top-Videos control surfaces a retry.
  const [campaignOptions, setCampaignOptions] = useState<
    DashboardCampaignOption[]
  >([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/community/campaign-options");
        if (!res.ok) return;
        const rows = (await res.json()) as DashboardCampaignOption[];
        if (cancelled || !Array.isArray(rows)) return;
        setCampaignOptions(rows);
      } catch {
        // Filter stays hidden if the list fails.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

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
    if (args.campaignId) params.set("campaignId", args.campaignId);
    const res = await fetch(`/api/community/top-videos?${params.toString()}`);
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: "Request failed" }));
      throw new Error(body.error ?? `HTTP ${res.status}`);
    }
    return (await res.json()) as TopVideosPage;
  }, []);

  // Latest-Posts page fetcher — the shared LatestPostsSection pointed at the
  // community endpoint (the component's default fetcher is brand-scoped).
  const fetchLatestPosts = useCallback<FetchLatestPosts>(
    async ({ offset, limit, campaignId }) => {
      const params = new URLSearchParams({
        offset: String(offset),
        limit: String(limit),
      });
      if (campaignId) params.set("campaignId", campaignId);
      const res = await fetch(
        `/api/community/latest-posts?${params.toString()}`,
      );
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      return await res.json();
    },
    [],
  );

  if (error) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Card className="max-w-md p-6 text-center">
          <AlertOctagon className="mx-auto h-10 w-10 text-themed-dim mb-3" />
          <h2 className="text-body-sm mb-1 text-themed">
            Could not load dashboard
          </h2>
          <p className="text-body-sm text-themed-muted">{error}</p>
          <Button
            variant="primary"
            size="sm"
            className="mt-4"
            onClick={() => fetchData(window)}
          >
            <RefreshCw className="h-4 w-4 mr-2" />
            Retry
          </Button>
        </Card>
      </div>
    );
  }

  // Only blank to the skeleton on the FIRST load (no data yet). A window-toggle
  // or Refresh refetch keeps the current dashboard on screen (Refresh button
  // spins, trend toggle dims) so the page doesn't flash to skeleton each time.
  if (!data) {
    return <DashboardSkeleton />;
  }

  const hidden = new Set(data.hiddenBlocks ?? []);

  return (
    <div className="space-y-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <p className="mb-1 text-micro uppercase text-themed-dim">
            Community analytics
          </p>
          <h1 className="text-heading-2 text-themed">
            {data.communityName}
            {headingSuffix(data.communityName, "community") && (
              <>
                {" "}
                <span className="text-themed-muted">community</span>
              </>
            )}
          </h1>
          <p className="mt-1.5 text-sm text-themed-muted">
            {data.hero.totalMembers} member
            {data.hero.totalMembers !== 1 ? "s" : ""} across all their brands and
            UGC deals
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
        {/* Preview your own community exactly as a member sees it. This is the
            ONLY entry point to a Student view since the sidebar's "Owner ·"
            program group was removed as a duplicate of the workspace nav. */}
        <StudentViewLauncher />
        <Button
          variant="ghost"
          size="sm"
          className="border border-themed"
          onClick={handleRefresh}
          isLoading={isLoading || isRefreshing}
          disabled={isLoading || isRefreshing}
        >
          {!(isLoading || isRefreshing) && <RefreshCw className="h-4 w-4 mr-2" />}
          {isRefreshing
            ? "Syncing…"
            : isLoading
              ? "Refreshing…"
              : "Refresh"}
        </Button>
        </div>
      </div>

      {/* Creator trend alerts — renders ONLY when unread alerts exist; fetch
          failures are silent (alerts are secondary to the dashboard).
          MONEY-FREE: community alert rows carry no pay data. */}
      <AlertNotificationStrip variant="community" />

      {/* Per-creator reminders this team set that have come due today (or
          earlier). The SAME card the brand dashboard mounts — a manager's
          private to-do about a student is not a side-specific feature. Renders
          NOTHING unless somebody here scheduled something. */}
      <CreatorRemindersDueCard variant="community" />

      {/* OVERVIEW band — the brand dashboard's range-filterable hero tiles
          (shared component), community variant: Members · Videos · Views ·
          Audience · Payouts with All time/Day/Week/Month/Custom tabs (no
          Cycle tab — a pay CYCLE is a money construct; the leader-only payouts
          TOTAL still renders, same tile as the brand's). Replaces the fixed
          all-time HeroKpiRow (brand parity — the brand page made the same
          swap). */}
      <BrandOverviewSection
        key={`ov-${refreshNonce}`}
        variant="community"
        onPeriodChange={setPeriod}
        hiddenCards={hidden}
      />

      {/* The 16 visuals — lazy recharts bundle. The 30d/90d toggle lives on the
          Trends heading inside this module (it scopes the trend series only). */}
      <DashboardCharts
        trends={data.trends}
        creators={data.creators}
        content={data.content}
        window={window}
        onWindowChange={setWindow}
        isRefreshing={isLoading}
        hiddenCards={data.hiddenBlocks}
      />

      {/* Creator-share donuts — who drives videos / per-platform views /
          engagement (Top 10 creators + Others), directly below the Content
          band. Scoped by the Overview selector; community-scoped server-side
          (money-free payload). */}
      <CreatorShareSection
        key={`share-${refreshNonce}`}
        endpoint="/api/community/creator-shares"
        period={period}
        hiddenCards={hidden}
      />

      {/* The ONE combined leaderboard (shared with the brand dashboard) —
          Top-5 cards (default) ↔ all-creators medal rows. It starts from the
          baked all-time payload for first paint, then refetches from the
          windowed endpoint keyed by the Overview selector.
          Affordances are IDENTICAL to the brand dashboard's leaderboard: the
          card/row opens the MEMBER'S DETAIL PAGE (it used to fire "View as"
          instead, so a leader could never reach /community/creators/[id] from
          here), and the explicit per-card/row "View as" starts the read-only
          session the removed Members table used to carry. */}
      {!hidden.has("leaderboard") && (
      <WindowedCreatorLeaderboard
        key={`lb-${refreshNonce}`}
        initialEntries={data.leaderboard}
        endpoint="/api/community/dashboard-leaderboard"
        period={period}
        showAllCreatorsView
        onSelect={(creatorId) => router.push(`/community/creators/${creatorId}`)}
        onViewAs={viewAs}
      />
      )}

      {/* Roadmap overview — overall completion + who's behind (self-fetches
          /api/community/roadmap/overview; self-hides when no published roadmap).
          Sits by the leaderboard since both are member-management surfaces. */}
      {!hidden.has("roadmapOverview") && (
        <CommunityRoadmapOverview key={`rm-${refreshNonce}`} />
      )}

      {/* Editor productivity — per-editor videos edited + avg edit time. Owner +
          managers only (endpoint requireOrgLeader-gated); self-hides when the
          org has no editors. MONEY-FREE (counts + durations only). */}
      {!hidden.has("editorProductivity") && (
        <EditorProductivitySection key={`ep-${refreshNonce}`} />
      )}

      {/* Top Videos + Latest Posts — side by side >=lg, stacked on mobile
          (owner 2026-07-17: "the top post and latest post should be two
          smaller blocks, just like how it is on the brand side" — mirrors
          the brand dashboard's Top Videos / Top Creators pairing, the same
          grid this card's own internal layout (range tabs stacked over sort
          tabs) is already built to fit at half width). Same data, same
          fetchers — visual restructure only. */}
      {( !hidden.has("topVideos") || !hidden.has("latestPosts") ) && (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Top Videos — interactive (brand parity): owns its
            Day/Week/Month/Custom range tabs, views/recent sort + Prev/Next
            page pagination via /api/community/top-videos; the payload bakes the
            all-time first page. */}
        {!hidden.has("topVideos") && (
        <BrandTopVideos
          key={`tv-${refreshNonce}`}
          initialVideos={data.content.topVideos}
          fetchTopVideos={fetchTopVideos}
          scopeLabel="across the community"
          // Self-heal rung for rows served with NO thumbnail URL (legacy
          // null-mediaUrl syncs). /api/thumbnail's org-scope guard admits the
          // community leader for any member's post — the same recovery the
          // brand dashboard wires through its lens route (parity fix).
          thumbnailHealUrl={(postId) =>
            `/api/thumbnail?id=${encodeURIComponent(postId)}&type=PLATFORM_POST`
          }
          campaignOptions={campaignOptions}
        />
        )}

        {/* Latest Posts — the members' newest posts (postedAt desc), NOT
            de-duped: IG + TikTok copies are separate rows by design. Shared
            section pointed at /api/community/latest-posts with its own
            Prev/Next page pager over the server cursor. */}
        {!hidden.has("latestPosts") && (
        <LatestPostsSection
          key={`lp-${refreshNonce}`}
          fetchLatestPosts={fetchLatestPosts}
          subtitle="Newest posts across your members · cross-platform copies listed separately"
          thumbnailHealUrl={(postId) =>
            `/api/thumbnail?id=${encodeURIComponent(postId)}&type=PLATFORM_POST`
          }
          campaignOptions={campaignOptions}
        />
        )}
      </div>
      )}
    </div>
  );
}

/**
 * On-brand loading state: a structural skeleton that mirrors the real layout
 * (header → overview tiles → lead chart → 3-up grid → leaderboard) so the page
 * doesn't jump on hydrate. Plates are STATIC: `.skeleton-shimmer` is an
 * infinite CSS sweep, and V2.1 motion is an event, never an ambience (the same
 * call `ui/StatCard`'s own `loading` state makes). Frames stay `.chart-card` so
 * the placeholder reads as the real layout.
 */
function DashboardSkeleton() {
  return (
    <div className="space-y-10" aria-busy="true" aria-label="Loading dashboard">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <div className="h-8 w-64 bg-[var(--surface-secondary)]" />
          <div className="h-4 w-44 bg-[var(--surface-secondary)]" />
        </div>
        <div className="h-9 w-40 bg-[var(--surface-secondary)]" />
      </div>

      {/* Overview tile row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="chart-card h-[148px] bg-[var(--surface-secondary)]" />
        ))}
      </div>

      {/* Lead chart + 3-up */}
      <div className="space-y-5">
        <div className="chart-card h-[372px] bg-[var(--surface-secondary)]" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="chart-card h-[292px] bg-[var(--surface-secondary)]" />
          ))}
        </div>
      </div>

      {/* Leaderboard */}
      <div className="chart-card h-[320px] bg-[var(--surface-secondary)]" />
    </div>
  );
}
