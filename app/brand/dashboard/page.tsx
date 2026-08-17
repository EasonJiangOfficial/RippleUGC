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
 *     cards ↔ all-creators medal rows, period-scoped by the Overview selector)
 *   → Top Videos + Top Creators side by side (range tabs, click-throughs to
 *     the live post / the creator's platform profile)
 *
 * The chart sections are the SAME data-driven components the community dashboard
 * renders — imported directly from `app/community/dashboard/charts` (no chart
 * code duplicated). The payload comes from `/api/brand/dashboard`, which shares
 * the org-agnostic aggregation core with the community route. The baked
 * leaderboard seeds first paint; `/api/brand/dashboard-leaderboard` refetches
 * the selected Overview window.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RefreshCw, AlertOctagon, DollarSign } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { WindowedCreatorLeaderboard } from "@/components/leaderboard/WindowedCreatorLeaderboard";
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
  DashboardCampaignOption,
} from "@/lib/community/dashboard-types";
import {
  DEFAULT_OVERVIEW_PERIOD,
  type OverviewPeriod,
} from "@/lib/brand/overview-period";
import { AlertNotificationStrip } from "@/components/alerts/AlertNotificationStrip";
import { CreatorRemindersDueCard } from "@/components/org/CreatorRemindersDueCard";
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
  /** All-time views ranking (money-free), FULL roster. Rows carry `accounts`
   *  in the PAYLOAD; no leaderboard view renders the @handles. */
  leaderboard: CommunityLeaderboardEntry[];
  hiddenBlocks?: string[];
}

const DashboardCharts = dynamic(
  () => import("@/app/community/dashboard/charts/DashboardCharts"),
  {
    ssr: false,
    loading: () => (
      <div className="space-y-5">
        <div className="chart-card h-[372px]" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="chart-card h-[292px]" />
          ))}
        </div>
      </div>
    ),
  },
);

// Creator-share donut band (Top 10 + Others by creator) — lazy like the other
// recharts bundles. Self-contained: it fetches /api/brand/creator-shares
// itself with the Overview period, so the dashboard payload is untouched.
const CreatorShareSection = dynamic(() => import("./CreatorShareSection"), {
  ssr: false,
  loading: () => (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="chart-card h-[320px]" />
      ))}
    </div>
  ),
});

export default function BrandDashboardPage() {
  const router = useRouter();
  const toast = useToast();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [window, setWindow] = useState<DashboardWindow>("30d");
  const [period, setPeriod] = useState<OverviewPeriod>(
    DEFAULT_OVERVIEW_PERIOD,
  );
  // True while the manual "Refresh" sync is hitting the platforms. Separate
  // from `isLoading` (a plain read refetch) so the button can show "Syncing…"
  // and stay disabled across the whole sync → refetch round-trip.
  const [isSyncing, setIsSyncing] = useState(false);
  // Bumped after a successful sync to force the self-fetching sub-sections
  // (overview tiles, cost-per-download, creator shares, top videos/creators,
  // latest posts) to remount and refetch their now-stale data. The main
  // dashboard payload is refetched directly via `fetchData`.
  const [refreshNonce, setRefreshNonce] = useState(0);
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

  // Manual "Refresh" — unlike a plain refetch, this first re-syncs every brand
  // creator's videos + view metrics from the platforms (POST /api/brand/refresh,
  // 5/day cap), THEN re-reads the dashboard so the new numbers show. On success
  // we bump `refreshNonce` to remount the self-fetching sub-sections too, since
  // they don't share the main payload.
  const handleRefresh = useCallback(async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    try {
      const res = await fetch("/api/brand/refresh", { method: "POST" });
      const body = await res.json().catch(() => ({}) as Record<string, unknown>);

      if (res.status === 429) {
        toast.warning(
          typeof body.error === "string"
            ? body.error
            : "Daily refresh limit reached. Try again tomorrow.",
        );
        return;
      }
      if (!res.ok) {
        toast.error(
          typeof body.error === "string" ? body.error : "Refresh failed",
        );
        return;
      }

      const synced = typeof body.synced === "number" ? body.synced : 0;
      const creatorsAffected =
        typeof body.creatorsAffected === "number" ? body.creatorsAffected : 0;
      const syncErrors = Array.isArray(body.syncErrors) ? body.syncErrors : [];

      if (synced > 0) {
        toast.success(
          `Synced ${synced} update${synced === 1 ? "" : "s"} across ${creatorsAffected} creator${
            creatorsAffected === 1 ? "" : "s"
          }`,
        );
      } else {
        toast.info("Metrics are already up to date");
      }
      if (syncErrors.length > 0) {
        toast.warning(
          `${syncErrors.length} account${syncErrors.length === 1 ? "" : "s"} couldn't be synced (check creator connections)`,
        );
      }

      // Re-read everything: main payload + remount the independent sections.
      setRefreshNonce((n) => n + 1);
      await fetchData(window);
    } catch {
      toast.error("Refresh failed. Please try again");
    } finally {
      setIsSyncing(false);
    }
  }, [isSyncing, toast, fetchData, window]);

  // Start a read-only "View as" session from the leaderboard — the SAME
  // affordance the community dashboard's leaderboard has always had, and the
  // same starter the brand creators page uses (POST sets the signed httpOnly
  // rc_impersonate cookie server-side, then we soft-navigate into the creator
  // dashboard; middleware enforces read-only regardless).
  const [viewingAs, setViewingAs] = useState<string | null>(null);
  const viewAs = useCallback(
    async (creatorId: string) => {
      // One session at a time — a second click while one is being minted is a
      // no-op (mirrors the community dashboard's guard).
      if (viewingAs !== null) return;
      setViewingAs(creatorId);
      try {
        const res = await fetch(`/api/brand/impersonate/${creatorId}`, {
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
          err instanceof Error ? err.message : "Could not start view-as session",
        );
        setViewingAs(null);
      }
    },
    [router, toast, viewingAs],
  );

  // Top-Videos control fetcher — drives the Content band's range tabs + "Show
  // more" pagination off the focused `/api/brand/top-videos` endpoint (NOT a full
  // dashboard refetch). Brand-scoped server-side; throws on a non-2xx so the
  // ContentSection control surfaces a retry.
  const [campaignOptions, setCampaignOptions] = useState<
    DashboardCampaignOption[]
  >([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/brand/campaigns");
        if (!res.ok) return;
        const rows = (await res.json()) as { id: string; name: string }[];
        if (cancelled || !Array.isArray(rows)) return;
        setCampaignOptions(
          rows
            .filter((r) => r?.id && r?.name)
            .map((r) => ({ id: r.id, name: r.name }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        );
      } catch {
        // Filter stays hidden if the list fails — cards still work unfiltered.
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
  // size; Prev/Next page over the server cursor five at a time.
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
        {/* Flat framed panel, not the shadcn Card — depth is structural. */}
        <div className="chart-card max-w-md p-6 text-center">
          <AlertOctagon
            className="mx-auto mb-3 h-8 w-8 text-[var(--color-danger)]"
            aria-hidden="true"
          />
          <h2 className="text-heading-3 text-themed">
            Could not load dashboard
          </h2>
          <p className="mt-1 text-body-sm text-themed-muted">{error}</p>
          <Button
            variant="primary"
            size="sm"
            className="mt-4"
            onClick={() => fetchData(window)}
          >
            <RefreshCw className="h-4 w-4 mr-2" />
            Retry
          </Button>
        </div>
      </div>
    );
  }

  // Only blank to the skeleton on the FIRST load (no data yet). A window-toggle
  // or Refresh refetch keeps the current dashboard on screen.
  if (!data) {
    return <DashboardSkeleton />;
  }

  const hidden = new Set(data.hiddenBlocks ?? []);

  return (
    <div className="space-y-10">
      {/* Header — the shared ui/PageHeader primitive (heading-1, muted body,
          right-aligned actions). The eyebrow sits above it rather than inside
          the <h1>, so the heading stays one accessible name. */}
      <div className="space-y-1.5">
        <p className="font-mono text-micro uppercase text-[var(--color-primary)]">
          Brand analytics
        </p>
        <PageHeader
          title={
            <>
              {data.communityName}{" "}
              <span className="text-[var(--color-primary)]">analytics</span>
            </>
          }
          description={`${data.hero.totalMembers} creator${
            data.hero.totalMembers !== 1 ? "s" : ""
          } on your campaign`}
          actions={
            <>
              <Link href="/brand/payments">
                <Button
                  variant="ghost"
                  size="sm"
                  className="border border-[var(--border-strong)]"
                >
                  <DollarSign className="h-4 w-4 mr-2" />
                  Payouts
                </Button>
              </Link>
              <Button
                variant="ghost"
                size="sm"
                className="border border-[var(--border-strong)]"
                onClick={handleRefresh}
                isLoading={isSyncing || isLoading}
                disabled={isSyncing || isLoading}
                title="Re-sync every creator's videos & view counts from the platforms (5/day)"
              >
                {!(isSyncing || isLoading) && (
                  <RefreshCw className="h-4 w-4 mr-2" />
                )}
                {isSyncing ? "Syncing…" : isLoading ? "Refreshing…" : "Refresh"}
              </Button>
            </>
          }
        />
      </div>

      {/* Creator trend alerts — renders ONLY when unread alerts exist; fetch
          failures are silent (alerts are secondary to the dashboard). */}
      <AlertNotificationStrip variant="brand" />

      {/* Per-creator reminders this team set that have come due today (or
          earlier). Renders NOTHING unless somebody here scheduled something, so
          it is not a standing second feed. Deliberately NOT folded into the
          alert strip above and NOT behind the alerts toggles — see the header
          comment in CreatorRemindersDueCard. */}
      <CreatorRemindersDueCard variant="brand" />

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
        {/* `refreshNonce` in the key forces a remount (→ refetch) after a
            manual sync; these sections own their own fetch and don't read the
            main payload. */}
        <BrandOverviewSection
          key={`overview-${refreshNonce}`}
          onPeriodChange={setPeriod}
          hiddenCards={hidden}
        />
        <CostPerDownloadTile key={`cpd-${refreshNonce}`} window={window} />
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
        hiddenCards={data.hiddenBlocks}
      />

      {/* Creator-share donuts — who drives videos / per-platform views /
          engagement (Top 10 creators + Others), directly below the Content
          band. Scoped by the Overview selector; brand-scoped server-side. */}
      <CreatorShareSection
        key={`shares-${refreshNonce}`}
        period={period}
        hiddenCards={hidden}
      />

      {/* The ONE combined creator leaderboard — Top-5 cards (default) ↔
          all-creators medal rows, with the Most Views / Most Videos toggle
          (client-side re-sort over the FULL roster payload). It starts from
          the baked all-time payload for first paint, then refetches from the
          windowed endpoint keyed by the Overview selector.
          Affordances are IDENTICAL to the community dashboard's leaderboard:
          the card/row opens the creator's detail page, and the explicit
          per-card/row "View as" starts a read-only session. */}
      {!hidden.has("leaderboard") && (
      <WindowedCreatorLeaderboard
        key={`leaderboard-${refreshNonce}`}
        initialEntries={data.leaderboard}
        endpoint="/api/brand/dashboard-leaderboard"
        period={period}
        showAllCreatorsView
        onSelect={(creatorId) => router.push(`/brand/creators/${creatorId}`)}
        onViewAs={viewAs}
      />
      )}

      {/* Top Videos + Top Creators — side by side >=lg, stacked on mobile
          (owner: "you use to have the top creators next to the top videos...
          just like the Top videos"). Each card owns its own Day/Week/Month/
          All/Custom range tabs; BOTH paginate Prev/Next ("1–5 of N") — the
          unified dashboard pager standard. Top Creators ranks by in-range
          views over the same brand-scoped post set and links each handle
          chip to the creator's profile on that platform. */}
      {(!hidden.has("topVideos") || !hidden.has("topCreators")) && (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {!hidden.has("topVideos") && (
        <BrandTopVideos
          key={`topvideos-${refreshNonce}`}
          initialVideos={data.content.topVideos}
          fetchTopVideos={fetchTopVideos}
          // Self-heal expired CDN thumbnails through the brand-lens route
          // (one-shot onError swap inside PostThumbnail — B4).
          thumbnailHealUrl={(postId) =>
            `/api/brand/posts/${encodeURIComponent(postId)}/thumbnail`
          }
          campaignOptions={campaignOptions}
        />
        )}
        {!hidden.has("topCreators") && (
        <BrandTopCreators
          key={`topcreators-${refreshNonce}`}
          fetchTopCreators={fetchTopCreators}
        />
        )}
      </div>
      )}

      {/* Latest Posts — the brand's newest posts (postedAt desc), NOT de-duped:
          IG + TikTok copies are separate rows by design. Self-contained — owns
          its own /api/brand/latest-posts fetch + Prev/Next page pager over
          the server cursor.
          (The old bottom creators TABLE folded into the leaderboard's
          all-creators view above; per-creator earnings live on /brand/payments
          and /brand/creators.) */}
      {!hidden.has("latestPosts") && (
      <LatestPostsSection
        key={`latest-${refreshNonce}`}
        thumbnailHealUrl={(postId) =>
          `/api/brand/posts/${encodeURIComponent(postId)}/thumbnail`
        }
        campaignOptions={campaignOptions}
      />
      )}
    </div>
  );
}

/**
 * On-brand loading state mirroring the real layout (header → hero KPI row →
 * lead chart → 3-up grid → table) so the page doesn't jump on hydrate.
 *
 * The placeholders are STATIC plates (`--surface-secondary`), not the
 * `skeleton-shimmer` sweep: that sweep is an `animation-iteration-count:
 * infinite`, and V2.1 allows no infinite loop outside RippleLoader.
 */
function DashboardSkeleton() {
  return (
    <div className="space-y-10" aria-busy="true" aria-label="Loading dashboard">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <div className="h-7 w-64 bg-[var(--surface-secondary)]" />
          <div className="h-4 w-44 bg-[var(--surface-secondary)]" />
        </div>
        <div className="h-9 w-40 bg-[var(--surface-secondary)]" />
      </div>

      {/* Hero KPI row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="chart-card h-[148px]" />
        ))}
      </div>

      {/* Lead chart + 3-up */}
      <div className="space-y-5">
        <div className="chart-card h-[372px]" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="chart-card h-[292px]" />
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="chart-card h-[320px]" />
    </div>
  );
}
