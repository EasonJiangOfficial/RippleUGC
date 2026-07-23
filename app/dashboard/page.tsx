"use client";

import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Confetti } from "@/components/ui/Confetti";
import { ConsistencyHeatmap } from "@/components/dashboard/ConsistencyHeatmap";
import { ExpiredTokenBanner } from "@/components/dashboard/ExpiredTokenBanner";
import { TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import { useToast } from "@/lib/toast-context";
import dynamic from "next/dynamic";
import { motion, useMotionValue, useSpring } from "framer-motion";

// Lazy-load the recharts chart so the dashboard shell and stat cards
// paint immediately without blocking on the heavy recharts bundle.
const CampaignViewsChart = dynamic(
  () =>
    import("@/components/dashboard/CampaignViewsChart").then(
      (m) => m.CampaignViewsChart,
    ),
  {
    ssr: false,
    loading: () => (
      <div className="h-[220px] flex items-center justify-center">
        <RippleLoader variant="inline" />
      </div>
    ),
  },
);

// The PORTED brand/community analytics bands (cadence calendar · earnings ·
// platform-mix trio), creator-scoped — lazy like the leader dashboards'
// chart bundles so recharts stays off the initial paint.
const CreatorAnalyticsBands = dynamic(
  () =>
    import("./CreatorAnalyticsBands").then((m) => m.CreatorAnalyticsBands),
  {
    ssr: false,
    loading: () => (
      <div className="space-y-5">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="chart-card skeleton-shimmer h-[320px]" />
          <div className="chart-card skeleton-shimmer h-[320px]" />
        </div>
      </div>
    ),
  },
);
import {
  CalendarClock,
  CheckCircle2,
  AlertOctagon,
  Eye,
  Heart,
  MessageCircle,
  DollarSign,
  TrendingUp,
  RefreshCw,
  Folders,
  Instagram,
  Video,
  Users,
  MousePointerClick,
} from "lucide-react";
// The SHARED brand/community dashboard sections (owner correction 2026-07-20:
// "use the ones that are on the brand side and also the community side …
// reroute them to only showcase things from the specific creator") — mounted
// with creator-scoped fetchers, exactly like the community dashboard mounts
// them with community-scoped ones.
import { BrandTopVideos } from "@/app/brand/dashboard/BrandTopVideosSection";
import type {
  ControlledTopVideosRange,
  FetchTopVideos,
} from "@/app/brand/dashboard/BrandTopVideosSection";
import { LatestPostsSection } from "@/app/brand/dashboard/LatestPostsSection";
import type { FetchLatestPosts } from "@/app/brand/dashboard/LatestPostsSection";
import type { TopVideo, TopVideosPage } from "@/lib/community/dashboard-types";
// Direct module import (NOT the @/lib/community barrel) — this hook is
// client-safe by construction and the barrel would drag Prisma/ioredis into
// the browser bundle. Same import the Sidebar uses.
import { useImpersonationStatus } from "@/lib/community/use-impersonation";
// Greeting name selection (creator name while impersonating, else session name).
// Lives in its own pure module so it is unit-testable without this heavy page.
import { resolveGreetingName } from "@/lib/dashboard/greeting-name";
import { useCreatorOnboardingRoadmap } from "@/components/creator/useCreatorOnboardingRoadmap";
// Page-level analytics range (owner: "add a selector for time frame … then
// when you switch it toggles all the analytics"): pure range/window/URL
// helpers + the shared pill/picker UI extracted from the Top-videos card.
import {
  DASHBOARD_RANGE_TABS,
  type DashboardRangeKey,
  type DashboardRangeState,
  encodeDashboardRangeParams,
  parseDashboardRangeParams,
  resolveDashboardWindow,
  viaRippleLabel,
} from "@/lib/dashboard/range";
import {
  CustomRangePicker,
  SegmentedTabs,
} from "@/components/dashboard/RangeControls";

interface DashboardData {
  scheduledCount: number;
  publishedToday: number;
  publishedThisWeek: number;
  failedTotal: number;
  totalPosted: number;
  totalViews: number;
  totalLikes: number;
  totalComments: number;
  platformPostCount: number;
  totalEarnings: number;
  instagramViews: number;
  tiktokViews: number;
  youtubeViews: number;
  refreshCount: number;
  maxRefreshes: number;
  canRefresh: boolean;
  plan?: string;
  recentPosts: any[];
  campaigns: any[];
}

// Compact format ("1.8M", "126K") keeps stat tiles readable when numbers
// grow. Below 10k we stay precise; at scale the precision noise hurts more
// than it helps for an at-a-glance card.
function formatCompactNumber(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (Math.abs(n) < 10_000) return n.toLocaleString();
  return new Intl.NumberFormat("en", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(n);
}

function AnimatedNumber({
  value,
  compact = false,
}: {
  value: number;
  compact?: boolean;
}) {
  const motionVal = useMotionValue(0);
  const spring = useSpring(motionVal, { stiffness: 100, damping: 20, mass: 0.5 });
  const [display, setDisplay] = useState(0);

  useEffect(() => {
    motionVal.set(value);
  }, [value, motionVal]);

  useEffect(() => {
    const unsub = spring.on("change", (v) => setDisplay(Math.round(v)));
    return unsub;
  }, [spring]);

  return <>{compact ? formatCompactNumber(display) : display.toLocaleString()}</>;
}

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

// ─── Instagram (last 30 days) widget ───────────────────────────────────────

interface DashboardAccountInsightDataPoint {
  readonly date: string;
  readonly value: number;
}

interface DashboardAccountInsights {
  readonly reach: DashboardAccountInsightDataPoint[];
  readonly views: DashboardAccountInsightDataPoint[];
  readonly accountsEngaged: DashboardAccountInsightDataPoint[];
  readonly totalInteractions: DashboardAccountInsightDataPoint[];
  readonly netFollowerChange: number | null;
  readonly profileLinksTaps: number | null;
}

interface DashboardAccountSummary {
  readonly username: string;
  readonly profilePictureUrl: string | null;
}

interface InstagramInsightsResponse {
  readonly accountInsights: DashboardAccountInsights | null;
  readonly account: DashboardAccountSummary | null;
  /**
   * Set when the only IG accounts the user has are POST_FOR_ME-provider —
   * Meta Insights can't authenticate with PFM tokens, so the widget
   * hides itself instead of rendering a useless "Connect Instagram"
   * prompt for a user who clearly has IG connected for posting.
   */
  readonly providerLimitation?: "PFM_ONLY";
}

function sumSeries(series: readonly DashboardAccountInsightDataPoint[]): number {
  return series.reduce((sum, p) => sum + p.value, 0);
}

function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function InstagramInsightsWidget() {
  const [data, setData] = useState<InstagramInsightsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setErrorMessage(null);

    fetch("/api/dashboard/instagram-insights")
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as
          | (InstagramInsightsResponse & { error?: string })
          | null;
        if (cancelled) return;
        if (!res.ok) {
          setErrorMessage(json?.error ?? "Could not load Instagram insights.");
          setData(null);
          return;
        }
        setData(json ?? null);
      })
      .catch(() => {
        if (cancelled) return;
        setErrorMessage("Could not load Instagram insights.");
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (isLoading) {
    return (
      <Card className="p-5">
        <div className="flex items-center gap-2 mb-4">
          <Instagram className="h-4 w-4 text-blue-400" />
          <h2 className="text-sm font-semibold text-themed">
            Instagram (last 30 days)
          </h2>
        </div>
        <div className="flex items-center justify-center py-8">
          <RippleLoader variant="inline" />
        </div>
      </Card>
    );
  }

  // PFM-only users get no widget — Meta Insights can't authenticate
  // with PFM tokens, so the "Connect Instagram" prompt would be a
  // confusing dead end for users who CLEARLY have IG connected for
  // posting. Render nothing.
  if (data?.providerLimitation === "PFM_ONLY") {
    return null;
  }

  // No IG account connected → connect prompt
  if (!data || data.account === null) {
    return (
      <Card className="p-5">
        <div className="flex items-center gap-2 mb-3">
          <Instagram className="h-4 w-4 text-blue-400" />
          <h2 className="text-sm font-semibold text-themed">
            Instagram (last 30 days)
          </h2>
        </div>
        <div className="flex flex-col items-center justify-center py-4 gap-2">
          <p className="text-xs text-themed-dim text-center">
            Connect an Instagram Business account to see reach, engagement, and follower stats here.
          </p>
          <Link href="/accounts">
            <Button variant="primary" size="sm">
              Connect Instagram
            </Button>
          </Link>
        </div>
      </Card>
    );
  }

  if (errorMessage || data.accountInsights === null) {
    return (
      <Card className="p-5">
        <div className="flex items-center gap-2 mb-3">
          <Instagram className="h-4 w-4 text-blue-400" />
          <h2 className="text-sm font-semibold text-themed">
            Instagram (last 30 days)
          </h2>
          <span className="text-xs text-themed-dim ml-auto">@{data.account.username}</span>
        </div>
        <div className="py-4 text-center">
          <AlertOctagon className="h-5 w-5 text-amber-400 mx-auto mb-2" />
          <p className="text-xs text-themed-muted">
            {errorMessage ?? "Insights are temporarily unavailable. Try again in a few minutes."}
          </p>
        </div>
      </Card>
    );
  }

  const insights = data.accountInsights;
  const reachTotal = sumSeries(insights.reach);
  const interactionsTotal = sumSeries(insights.totalInteractions);
  const profileTaps = insights.profileLinksTaps ?? 0;
  const netFollowers = insights.netFollowerChange ?? 0;

  return (
    <Card className="p-5">
      <div className="flex items-center gap-2 mb-4">
        <Instagram className="h-4 w-4 text-blue-400" />
        <h2 className="text-sm font-semibold text-themed">
          Instagram (last 30 days)
        </h2>
        <span className="text-xs text-themed-dim ml-auto">@{data.account.username}</span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="surface-secondary border border-themed rounded-xl p-3">
          <div className="flex items-center gap-1.5 text-themed-dim mb-1">
            <Eye className="w-3.5 h-3.5" />
            <span className="text-[10px] font-medium uppercase tracking-wider">Reach</span>
          </div>
          <p className="text-lg font-semibold text-themed tabular-nums">
            {fmtCompact(reachTotal)}
          </p>
        </div>

        <div className="surface-secondary border border-themed rounded-xl p-3">
          <div className="flex items-center gap-1.5 text-themed-dim mb-1">
            <Heart className="w-3.5 h-3.5" />
            <span className="text-[10px] font-medium uppercase tracking-wider">Engagement</span>
          </div>
          <p className="text-lg font-semibold text-themed tabular-nums">
            {fmtCompact(interactionsTotal)}
          </p>
        </div>

        <div className="surface-secondary border border-themed rounded-xl p-3">
          <div className="flex items-center gap-1.5 text-themed-dim mb-1">
            <MousePointerClick className="w-3.5 h-3.5" />
            <span className="text-[10px] font-medium uppercase tracking-wider">Profile Taps</span>
          </div>
          <p className="text-lg font-semibold text-themed tabular-nums">
            {fmtCompact(profileTaps)}
          </p>
        </div>

        <div className="surface-secondary border border-themed rounded-xl p-3">
          <div className="flex items-center gap-1.5 text-themed-dim mb-1">
            <Users className="w-3.5 h-3.5" />
            <span className="text-[10px] font-medium uppercase tracking-wider">Net Followers</span>
          </div>
          <p
            className={`text-lg font-semibold tabular-nums ${
              netFollowers > 0
                ? "text-emerald-500"
                : netFollowers < 0
                  ? "text-red-500"
                  : "text-themed"
            }`}
          >
            {netFollowers > 0 ? "+" : ""}
            {fmtCompact(netFollowers)}
          </p>
        </div>
      </div>
    </Card>
  );
}

export default function DashboardPage() {
  const { data: session } = useSession();
  // Read-only "View as": when a leader impersonates a creator, the dashboard
  // greeting (and any other identity surface) must show the CREATOR, not the
  // leader/brand. Same hook the Sidebar uses to swap its profile name/avatar.
  const { impersonating, name: impersonatedName } = useImpersonationStatus();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const toast = useToast();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showConfetti, setShowConfetti] = useState(false);
  const [showRefreshPulse, setShowRefreshPulse] = useState(false);
  const { roadmap: creatorRoadmap } = useCreatorOnboardingRoadmap();
  const focusMode = creatorRoadmap?.focusMode ?? false;
  // The onboarding gate (`focusMode`) hides the real dashboard until the creator
  // plans their first week. Under a read-only "View as", NEVER gate — the leader
  // wants to see the creator's actual dashboard; the gate only applies to the
  // creator's OWN session. (`/api/creator/onboarding-roadmap` now resolves the
  // acting creator, so `creatorRoadmap` reflects the impersonated creator here.)
  const gated = focusMode && !impersonating;
  // While impersonating an incomplete creator, surface their real progress as a
  // quiet inline note instead of the full gate.
  const onboardingIncomplete =
    impersonating &&
    creatorRoadmap != null &&
    creatorRoadmap.done < creatorRoadmap.total;
  const showRefreshControls =
    creatorRoadmap != null && creatorRoadmap.done >= creatorRoadmap.total;
  const [campaignViewData, setCampaignViewData] = useState<{
    campaigns: any[];
    data: any[];
  } | null>(null);

  const isDemo = searchParams.get("demo") === "true";

  // ─── Page-level analytics range (1d · 1w · 2w · 1m · All time · Custom) ───
  // The URL is the source of truth (?range=1d|1w|2w|1m, or ?from&to for a
  // complete custom pick — same pattern /posts/create uses for ?tab), so a
  // reload keeps the selection and Back/Forward walk it.
  const {
    range: rangeKey,
    customStart,
    customEnd,
  } = parseDashboardRangeParams(new URLSearchParams(searchParams.toString()));
  // Custom pick still missing a bound → keep the previous data on screen
  // (no refetch), mirroring the Top-videos custom picker.
  const customPending =
    rangeKey === "custom" && !(customStart && customEnd);
  // The ONE from/to window every windowed fetch shares (/api/dashboard,
  // views-by-campaign, and the Top-videos card's controlled window). Null =
  // all-time (no params — today's exact behavior) or custom-pending.
  const win = useMemo(
    () => resolveDashboardWindow(rangeKey, { customStart, customEnd }),
    [rangeKey, customStart, customEnd],
  );
  // Subtle stat-strip loading state while a range switch refetches.
  const [isRangeLoading, setIsRangeLoading] = useState(false);

  /** Persist a selection to the URL (router.replace — no history spam). */
  const applyRangeParams = useCallback(
    (state: DashboardRangeState) => {
      const params = encodeDashboardRangeParams(
        new URLSearchParams(searchParams.toString()),
        state,
      );
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const handleRangeChange = useCallback(
    (next: DashboardRangeKey) => {
      applyRangeParams({
        range: next,
        // Keep any picked custom bounds while ON custom; presets/all drop them.
        customStart: next === "custom" ? customStart : "",
        customEnd: next === "custom" ? customEnd : "",
      });
    },
    [applyRangeParams, customStart, customEnd],
  );

  // First page of the creator's all-time top videos — the seed the shared
  // BrandTopVideos card paints before any tab/Show-more interaction. The
  // brand/community pages bake this page into their dashboard payloads; the
  // creator payload doesn't, so it rides alongside the main fetch below.
  const [topVideosSeed, setTopVideosSeed] = useState<TopVideo[]>([]);
  // Bumped after a manual refresh so the self-fetching Latest-Posts section
  // remounts + re-pulls its endpoint (community-dashboard parity).
  const [refreshNonce, setRefreshNonce] = useState(0);

  // Top-Videos control fetcher — drives the shared card's range tabs + sort +
  // "Show more" pagination off the focused `/api/dashboard/top-videos`
  // endpoint (creator-scoped server-side; View-as tenant-bound). Throws on a
  // non-2xx so the card surfaces a retry. Mirrors the community dashboard's
  // fetcher, pointed at the creator endpoint.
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
    const res = await fetch(`/api/dashboard/top-videos?${params.toString()}`);
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: "Request failed" }));
      throw new Error(body.error ?? `HTTP ${res.status}`);
    }
    return (await res.json()) as TopVideosPage;
  }, []);

  // Latest-Posts page fetcher — the shared LatestPostsSection pointed at the
  // creator endpoint (the component's default fetcher is brand-scoped).
  const fetchLatestPosts = useCallback<FetchLatestPosts>(
    async ({ offset, limit }) => {
      const params = new URLSearchParams({
        offset: String(offset),
        limit: String(limit),
      });
      const res = await fetch(
        `/api/dashboard/latest-posts?${params.toString()}`,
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

  // The Top-videos card's PAGE-CONTROLLED window: presets/custom map onto the
  // endpoint's `custom` range with the SAME from/to bounds every other
  // windowed fetch uses; All time maps to its native `all`. The card hides
  // its own range tabs and refetches when this changes (sort stays card-owned).
  const topVideosControlled = useMemo<ControlledTopVideosRange>(() => {
    if (rangeKey === "custom") {
      return {
        range: "custom",
        start: customStart || undefined,
        end: customEnd || undefined,
      };
    }
    if (win) return { range: "custom", start: win.from, end: win.to };
    return { range: "all" };
  }, [rangeKey, customStart, customEnd, win]);

  // Monotonic guard: a slow older payload refetch (rapid range flipping) must
  // not overwrite a newer one — same request-id discipline the shared cards use.
  const payloadReqRef = useRef(0);

  /** Refetch the main /api/dashboard payload for the ACTIVE window. */
  const refetchPayload = useCallback(async () => {
    const reqId = ++payloadReqRef.current;
    try {
      const params = new URLSearchParams();
      if (isDemo) params.set("demo", "true");
      if (win) {
        params.set("from", win.from);
        params.set("to", win.to);
      }
      const qs = params.toString();
      const res = await fetch(`/api/dashboard${qs ? `?${qs}` : ""}`);
      if (!res.ok) throw new Error("Failed to fetch dashboard data");
      const json = await res.json();
      if (reqId === payloadReqRef.current) setData(json);
    } catch (err: any) {
      if (reqId === payloadReqRef.current) setError(err.message);
    }
  }, [isDemo, win]);

  /**
   * Refetch the Top-videos seed (page 0 of the ACTIVE window, views sort) —
   * mount + manual Refresh only. Range switches afterwards are the card's own
   * controlled refetch, not a new seed. A seed failure degrades to an empty
   * first page (the card's own interactions still hit the endpoint and
   * surface their own retry) — it must not take the whole dashboard down.
   */
  const refetchSeed = useCallback(async () => {
    const seedPage = await fetchTopVideos({
      range: topVideosControlled.range,
      start: topVideosControlled.start,
      end: topVideosControlled.end,
      offset: 0,
      sort: "views",
    }).catch(() => null);
    setTopVideosSeed(seedPage ? seedPage.videos : []);
  }, [fetchTopVideos, topVideosControlled]);

  // Initial load: payload + seed together (the card mounts with its first
  // page ready — no blank flash), honoring any URL-restored window.
  useEffect(() => {
    void Promise.all([refetchPayload(), refetchSeed()]);
    // Mount-only: later range switches ride the dedicated effect below (and
    // the card's own controlled refetch); a manual Refresh calls both again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Range switch → refetch the payload for the new window with the subtle
  // stat-strip loading state. Skipped on mount (handled above, seed included)
  // and while a custom pick is missing a bound.
  const didMountRef = useRef(false);
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    if (customPending) return;
    setIsRangeLoading(true);
    void refetchPayload().finally(() => setIsRangeLoading(false));
    // Keyed on the WINDOW, not the callback identity (which changes with it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeKey, customStart, customEnd]);

  // Views by Campaign follows the page-level range (its own 7d/30d/90d
  // selector is GONE — owner 2026-07-21). All time sends range=90: the
  // endpoint's widest zero-filled day grid (a true full-history grid is
  // unbounded; documented on the route).
  useEffect(() => {
    if (customPending) return;
    const params = new URLSearchParams();
    if (win) {
      params.set("from", win.from);
      params.set("to", win.to);
    } else {
      params.set("range", "90");
    }
    fetch(`/api/dashboard/views-by-campaign?${params.toString()}`)
      .then((res) => {
        if (!res.ok) throw new Error(`views-by-campaign failed: ${res.status}`);
        return res.json();
      })
      .then(setCampaignViewData)
      .catch(console.error);
  }, [win, customPending]);

  useEffect(() => {
    if (searchParams.get("upgraded") === "true") {
      toast.success("Welcome to Pro! All features are now unlocked.");
      setShowConfetti(true);
      window.history.replaceState({}, "", "/dashboard");
    }
  }, [searchParams]);

  const handleRefresh = async () => {
    if (!data?.canRefresh) {
      toast.warning(
        `Daily refresh limit reached (0/${data?.maxRefreshes} remaining).`
      );
      return;
    }
    setIsRefreshing(true);
    try {
      const res = await fetch("/api/dashboard", { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Refresh failed");
      } else {
        toast.success(`Refreshed views for ${json.updated} posts`);
        setShowRefreshPulse(true);
        // Payload + seed re-pull for the ACTIVE window (the seed keeps the
        // remounted Top-videos card's first page in step with it).
        await Promise.all([refetchPayload(), refetchSeed()]);
        // Remount the self-fetching sections (Latest Posts) so they re-pull
        // their own endpoints after the sync — community-dashboard parity.
        setRefreshNonce((n) => n + 1);
      }
    } catch {
      toast.error("Could not refresh views");
    } finally {
      setIsRefreshing(false);
    }
  };

  if (error) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Card className="max-w-md p-6 text-center">
          <AlertOctagon className="mx-auto h-10 w-10 text-red-400 mb-3" />
          <h2 className="text-lg font-semibold mb-1 text-themed">
            Could not load dashboard
          </h2>
          <p className="text-themed-muted text-sm">{error}</p>
          <Button
            variant="primary"
            size="sm"
            className="mt-4"
            onClick={() => window.location.reload()}
          >
            Try again
          </Button>
        </Card>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Expired-token warning — persistent until dismissed */}
      <ExpiredTokenBanner />

      {/* Greeting + Actions */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl 2xl:text-3xl font-bold text-themed">
            {getGreeting()}, <span className="font-display italic text-[1.12em]">{resolveGreetingName(impersonating, impersonatedName, session?.user?.name)}</span>
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
            {gated
              ? "Complete your roadmap on Auto Poster to unlock your full dashboard."
              : "Here's your content performance overview."}
          </p>
          {onboardingIncomplete && (
            <p className="mt-0.5 text-xs text-themed-dim">
              Onboarding incomplete ({creatorRoadmap!.pct}%)
            </p>
          )}
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
        {/* ONE control row (owner: "This is too cramped. Move the time
            selector to the same row as the button"): the page-level analytics
            range selector and the Refresh Views button SHARE the row —
            selector first, action button on the trailing edge. `flex-wrap`
            collapses the cluster gracefully on narrow widths. The range
            selector drives every windowed card on the page; All time is the
            default. Hidden in focus mode (the analytics are too) — but NOT
            while impersonating (the leader sees the creator's full
            dashboard). */}
        {(showRefreshControls || !gated) && (
          <div className="flex flex-wrap items-center justify-start gap-3 sm:justify-end">
            {!gated && (
              <SegmentedTabs
                options={DASHBOARD_RANGE_TABS}
                value={rangeKey}
                onChange={handleRangeChange}
                ariaLabel="Analytics range"
                disabled={isRangeLoading}
              />
            )}
            {showRefreshControls && (
              <div className="flex items-center gap-3">
                {/* Bell moved to the global AppLayout header (owner 2026-07-02). */}
                <div className="relative">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={handleRefresh}
                    isLoading={isRefreshing}
                    // Gray out + block when the plan can't refresh (Free = 0/day) or a
                    // refresh is in flight. Previously the button had no disabled prop,
                    // so a Free user could click it and consume a refresh.
                    disabled={isRefreshing || !data?.canRefresh}
                    title={!data?.canRefresh ? "Upgrade to Pro to refresh metrics" : undefined}
                    data-tutorial="refresh-views"
                  >
                    <motion.span className="mr-2 inline-flex" animate={{ rotate: isRefreshing ? 360 : 0 }} transition={{ duration: 0.8, repeat: isRefreshing ? Infinity : 0, ease: "linear" }}>
                      <RefreshCw className="h-4 w-4" />
                    </motion.span>
                    Refresh Views
                  </Button>
                  {showRefreshPulse && (
                    <motion.span
                      className="absolute inset-0 rounded-lg border-2 border-emerald-400"
                      initial={{ opacity: 0.8, scale: 1 }}
                      animate={{ opacity: 0, scale: 1.5 }}
                      transition={{ duration: 0.6 }}
                      onAnimationComplete={() => setShowRefreshPulse(false)}
                    />
                  )}
                </div>
                <span className="text-xs text-themed-dim">
                  {data.plan === "ADMIN" ? "unlimited" : `${data.maxRefreshes - data.refreshCount}/${data.maxRefreshes} left`}
                </span>
              </div>
            )}
          </div>
        )}
        {/* Custom range picker — drops to its own line under the control row
            only while the Custom preset is active. */}
        {!gated && rangeKey === "custom" && (
          <div className="flex flex-col items-start gap-1.5 sm:items-end">
            <CustomRangePicker
              start={customStart}
              end={customEnd}
              onStart={(v) =>
                applyRangeParams({
                  range: "custom",
                  customStart: v,
                  customEnd,
                })
              }
              onEnd={(v) =>
                applyRangeParams({
                  range: "custom",
                  customStart,
                  customEnd: v,
                })
              }
              disabled={isRangeLoading}
            />
            {customPending && (
              <p className="text-xs text-themed-dim">
                Pick a start and end date to filter your analytics.
              </p>
            )}
          </div>
        )}
        </div>
      </div>

      <Confetti active={showConfetti} onComplete={() => setShowConfetti(false)} />

      {/* The roadmap/to-dos hub (CreatorWorkspaceHub) moved to Auto Poster
          (/posts/create) — owner directive: Analytics is pure analytics. */}

      {!gated && (
        <>

      {/* ── Compact Stat Strip ──
          Earnings kept on the current-palette primary (blue) tint, not the
          old amber/yellow highlight the owner named as a redesign kill
          (plan §5.2) — every tile now reads as one coherent row instead of
          the Earnings cell visually shouting over the rest. */}
      <Card
        data-tutorial="stat-cards"
        // Subtle range-refetch loading state (aria-busy + dimmed, the same
        // opacity treatment the section controls use while loading).
        aria-busy={isRangeLoading || undefined}
        className={`p-0 overflow-hidden transition-opacity ${
          isRangeLoading ? "opacity-60" : ""
        }`}
      >
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-x divide-[var(--glass-border)]">
          {[
            { label: "Posted", value: data.totalPosted, icon: CheckCircle2, color: "text-emerald-500" },
            { label: "Scheduled", value: data.scheduledCount, icon: CalendarClock, color: "text-blue-500" },
            // publishedThisWeek counts posts published THROUGH Ripple (a
            // scheduling stat), while "Posted" covers the full account
            // history of every connected platform. The label makes that
            // scope explicit — and LABEL HONESTY: it reflects the active
            // page-level range (all-time keeps the historical trailing-7d
            // semantic, hence "(7d)").
            { label: viaRippleLabel(rangeKey), value: data.publishedThisWeek, icon: TrendingUp, color: "text-blue-400" },
            { label: "Videos", value: data.platformPostCount, icon: Video, color: "text-blue-700 dark:text-blue-300" },
            {
              label: "Earnings",
              value: data.totalEarnings,
              icon: DollarSign,
              color: "text-blue-600 dark:text-blue-400",
              prefix: "$",
            },
            { label: "Failed", value: data.failedTotal, icon: AlertOctagon, color: data.failedTotal > 0 ? "text-red-500" : "text-themed-dim" },
          ].map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-3 2xl:p-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg 2xl:text-xl font-semibold text-themed tabular-nums">
                    {stat.prefix ?? ""}
                    <AnimatedNumber value={stat.value} />
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </Card>

      {/* ── Instagram (last 30 days) widget ── */}
      <InstagramInsightsWidget />

      {/* ── Charts Row ──
          5-col grid. Left column (col-span-3) is itself a flex-column
          stacking Views by Campaign on top of the GitHub-style Posting
          consistency heatmap so it fills the dead space that used to sit
          beneath the chart while the right column (Engagement + Platform
          split) extends further down. The whole row lines up vertically. */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        {/* Left stack — Views by Campaign + Posting consistency */}
        <div className="lg:col-span-3 flex flex-col gap-4 min-w-0">
        <motion.div
          data-tutorial="views-by-campaign"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.15 }}
        >
          <Card className="p-5">
            {/* The card's own 7d/30d/90d selector is GONE (owner 2026-07-21):
                the chart follows the page-level analytics range. All time
                renders the endpoint's widest 90d grid (see the route doc). */}
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold text-themed">
                Views by Campaign
              </h2>
            </div>
            {campaignViewData &&
            campaignViewData.campaigns.length > 0 &&
            campaignViewData.data.length > 0 ? (
              <CampaignViewsChart
                campaigns={campaignViewData.campaigns}
                data={campaignViewData.data}
              />
            ) : (
              <div className="h-[220px] flex flex-col items-center justify-center gap-3">
                <Folders className="h-8 w-8 text-themed-dim" />
                <p className="text-sm text-themed-dim">
                  No campaign data yet
                </p>
                <Link href="/campaigns">
                  <Button variant="primary" size="sm">
                    Create a campaign
                  </Button>
                </Link>
              </div>
            )}
          </Card>
        </motion.div>

        {/* Posting consistency (GitHub-style heatmap) — fills the dead
            space under Views by Campaign so the row visually balances
            with the taller Engagement + Platform stack on the right. */}
        <motion.div
          className="flex-1 min-w-0"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.22 }}
        >
          <ConsistencyHeatmap />
        </motion.div>
        </div>

        {/* Engagement + Platform split — narrower.
            `flex flex-col h-full` makes the column stretch to match the
            taller left stack; the Platform card claims `flex-1` so the
            empty space below it gets absorbed instead of showing as a
            visible gap on tall viewports. */}
        <motion.div
          className="lg:col-span-2 flex flex-col gap-4 h-full"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
        >
          {/* Engagement summary */}
          <Card className="p-5">
            <h2 className="text-sm font-semibold text-themed mb-4">
              Engagement
            </h2>
            <div className="grid grid-cols-2 gap-3">
              <div className="surface-secondary p-3 rounded-lg min-w-0">
                <div className="flex items-center gap-1.5 mb-1">
                  <Eye className="h-3.5 w-3.5 text-themed-dim shrink-0" />
                  <span className="text-xs text-themed-dim">Views</span>
                </div>
                <p
                  className="text-lg sm:text-xl 2xl:text-2xl font-semibold text-themed tabular-nums truncate"
                  title={data.totalViews.toLocaleString()}
                >
                  <AnimatedNumber value={data.totalViews} compact />
                </p>
              </div>
              <div className="surface-secondary p-3 rounded-lg min-w-0">
                <div className="flex items-center gap-1.5 mb-1">
                  <Heart className="h-3.5 w-3.5 text-themed-dim shrink-0" />
                  <span className="text-xs text-themed-dim">Likes</span>
                </div>
                <p
                  className="text-lg sm:text-xl 2xl:text-2xl font-semibold text-themed tabular-nums truncate"
                  title={data.totalLikes.toLocaleString()}
                >
                  <AnimatedNumber value={data.totalLikes} compact />
                </p>
              </div>
              <div className="surface-secondary p-3 rounded-lg min-w-0">
                <div className="flex items-center gap-1.5 mb-1">
                  <MessageCircle className="h-3.5 w-3.5 text-themed-dim shrink-0" />
                  <span className="text-xs text-themed-dim">Comments</span>
                </div>
                <p
                  className="text-lg sm:text-xl 2xl:text-2xl font-semibold text-themed tabular-nums truncate"
                  title={data.totalComments.toLocaleString()}
                >
                  <AnimatedNumber value={data.totalComments} compact />
                </p>
              </div>
              {data.totalEarnings > 0 && (
                <div className="surface-secondary p-3 rounded-lg border border-blue-500/20 min-w-0">
                  <div className="flex items-center gap-1.5 mb-1">
                    <DollarSign className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                    <span className="text-xs text-blue-600 dark:text-blue-400">
                      Earnings
                    </span>
                  </div>
                  <p
                    className="text-lg sm:text-xl font-semibold text-blue-600 dark:text-blue-400 tabular-nums truncate"
                    title={`$${data.totalEarnings.toLocaleString()}`}
                  >
                    ${formatCompactNumber(data.totalEarnings)}
                  </p>
                </div>
              )}
            </div>
          </Card>

          {/* Platform split — grows to fill remaining height so the right
              column matches the left stack and the gap below is absorbed. */}
          <Card data-tutorial="views-chart" className="p-5 flex-1">
            <h2 className="text-sm font-semibold text-themed mb-4">
              Views by Platform
            </h2>
            {data.totalViews > 0 ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Instagram className="h-4 w-4 text-[var(--color-instagram)]" />
                    <span className="text-sm text-themed">Instagram</span>
                  </div>
                  <span className="text-sm font-semibold text-themed tabular-nums">
                    {data.instagramViews.toLocaleString()}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
                  <motion.div
                    className="h-full rounded-full origin-left"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: Math.max(0.02, data.instagramViews / Math.max(data.totalViews, 1)) }}
                    transition={{ type: "spring", stiffness: 120, damping: 20, delay: 0.3 }}
                    style={{ backgroundColor: "var(--color-instagram)" }}
                  />
                </div>
                <div className="flex items-center justify-between mt-2">
                  <div className="flex items-center gap-2">
                    <TikTokIcon className="h-4 w-4 text-themed" />
                    <span className="text-sm text-themed">TikTok</span>
                  </div>
                  <span className="text-sm font-semibold text-themed tabular-nums">
                    {data.tiktokViews.toLocaleString()}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
                  <motion.div
                    className="h-full rounded-full origin-left"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: Math.max(0.02, data.tiktokViews / Math.max(data.totalViews, 1)) }}
                    transition={{ type: "spring", stiffness: 120, damping: 20, delay: 0.3 }}
                    style={{ backgroundColor: "var(--color-tiktok-accent)" }}
                  />
                </div>
                {data.youtubeViews > 0 && (
                  <>
                    <div className="flex items-center justify-between mt-2">
                      <div className="flex items-center gap-2">
                        <YouTubeIcon className="h-4 w-4 text-red-500" />
                        <span className="text-sm text-themed">YouTube</span>
                      </div>
                      <span className="text-sm font-semibold text-themed tabular-nums">
                        {data.youtubeViews.toLocaleString()}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
                      <motion.div
                        className="h-full rounded-full origin-left"
                        initial={{ scaleX: 0 }}
                        animate={{ scaleX: Math.max(0.02, data.youtubeViews / Math.max(data.totalViews, 1)) }}
                        transition={{ type: "spring", stiffness: 120, damping: 20, delay: 0.3 }}
                        style={{ backgroundColor: "#ef4444" }}
                      />
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center py-6 gap-2">
                <Eye className="h-6 w-6 text-themed-dim" />
                <p className="text-xs text-themed-dim text-center">
                  Connect accounts and sync posts to see views
                </p>
                <Link href="/accounts">
                  <Button variant="ghost" size="sm">
                    Connect account
                  </Button>
                </Link>
              </div>
            )}
          </Card>
        </motion.div>
      </div>

      {/* ── Ported analytics bands (owner: "bring them over… only for the
          creator and their metrics instead") ──
          The SHARED CadenceCard ("Your Videos Calendar" ↔ bars) +
          EarningsCard + ContentSection platform-mix trio, creator-scoped via
          /api/dashboard/analytics-bands + /api/dashboard/posting-calendar.
          Keyed by refreshNonce so a manual Refresh re-pulls them. */}
      <CreatorAnalyticsBands key={`bands-${refreshNonce}`} />

      {/* ── Top Videos + Latest Posts (owner correction 2026-07-20) ──
          The SHARED brand/community sections — NOT creator-custom modules —
          rerouted to the creator-scoped endpoints (/api/dashboard/top-videos,
          /api/dashboard/latest-posts). Same side-by-side two-smaller-blocks
          layout as the brand + community dashboards; the wrapper keeps the
          `recent-activity` tutorial anchor (app/onboarding/brand targets it). */}
      <motion.div
        data-tutorial="recent-activity"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.25 }}
      >
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Top Videos — interactive (brand/community parity): owns its
              Day/Week/Month/All/Custom range tabs, views/recent sort +
              Prev/Next page pagination via /api/dashboard/top-videos; the seed
              is the all-time first page fetched alongside the payload. */}
          <BrandTopVideos
            key={`tv-${refreshNonce}`}
            initialVideos={topVideosSeed}
            fetchTopVideos={fetchTopVideos}
            // The card's range tabs are REMOVED here (owner 2026-07-21): the
            // page-level selector owns the window and passes it down; the
            // card refetches when it changes. Sort stays card-owned. The
            // brand/community dashboards omit this prop and keep their tabs.
            controlledRange={topVideosControlled}
            scopeLabel="across your accounts"
            // Self-heal rung for rows the API serves with NO thumbnail URL
            // (legacy null-mediaUrl syncs — the API's own /api/thumbnail URL
            // only exists when a mediaUrl is stored). The org-scope guard on
            // /api/thumbnail admits the creator (own post) AND a leader under
            // View-as, so one route covers both sessions. Brand-dashboard
            // parity: without this rung those rows placeholder forever.
            thumbnailHealUrl={(postId) =>
              `/api/thumbnail?id=${encodeURIComponent(postId)}&type=PLATFORM_POST`
            }
          />

          {/* Latest Posts — the creator's newest posts (postedAt desc), NOT
              de-duped: IG + TikTok copies are separate rows by design. Shared
              section pointed at /api/dashboard/latest-posts with its own
              Prev/Next page pager over the server cursor. */}
          <LatestPostsSection
            key={`lp-${refreshNonce}`}
            fetchLatestPosts={fetchLatestPosts}
            subtitle="Your newest posts · cross-platform copies listed separately"
            thumbnailHealUrl={(postId) =>
              `/api/thumbnail?id=${encodeURIComponent(postId)}&type=PLATFORM_POST`
            }
          />
        </div>
      </motion.div>
        </>
      )}
    </div>
  );
}
