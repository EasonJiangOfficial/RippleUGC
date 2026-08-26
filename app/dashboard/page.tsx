"use client";

import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { Button } from "@/components/ui/Button";
// Wave 0 primitives (plan §3 Wave 0 / unit 3.1): the creator dashboard was
// THE outlier — its own stat strip, its own title block, its own empty state.
// All three are now the shared ones.
import { PageHeader } from "@/components/ui/PageHeader";
import { StatCard, type StatTone } from "@/components/ui/StatCard";
import { EmptyState } from "@/components/ui/EmptyState";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Confetti } from "@/components/ui/Confetti";
import { ConsistencyHeatmap } from "@/components/dashboard/ConsistencyHeatmap";
import { HiddenCampaignDisclosure } from "@/components/dashboard/HiddenCampaignDisclosure";
import { AnimatedNumber, formatCompactNumber } from "@/app/dashboard/animated-number";
import { fmtCompact } from "@/app/dashboard/format";
import { EngagementCard } from "@/app/dashboard/EngagementCard";
import { SectionHeading } from "@/app/community/dashboard/charts/TrendsSection";
import { useToast } from "@/lib/toast-context";
import dynamic from "next/dynamic";
import { motion } from "framer-motion";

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

// The PORTED brand/community analytics bands (earnings · platform-mix
// pair), creator-scoped — lazy like the leader dashboards' chart bundles so
// recharts stays off the initial paint. No Posting-cadence card here (owner:
// the creator already has ConsistencyHeatmap — see CreatorAnalyticsBands.tsx).
const CreatorAnalyticsBands = dynamic(
  () =>
    import("./CreatorAnalyticsBands").then((m) => m.CreatorAnalyticsBands),
  {
    ssr: false,
    // STATIC placeholder frames. `skeleton-shimmer` is a 1.6s infinite sweep —
    // ambience, and exactly the `animation-iteration-count: infinite` the
    // design-language audit fails on outside RippleLoader. A held frame says
    // "content lands here" just as well and says it without moving.
    loading: () => (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="chart-card h-[280px]" aria-hidden="true" />
        ))}
      </div>
    ),
  },
);

// "Earnings over time", split out of the analytics bands above so it can sit
// next to the Engagement stat card instead of the 280px-tall platform-mix
// chart trio (layout restructure — see CreatorAnalyticsBands.tsx's file
// header: pairing Earnings with cards of very different natural height was
// exactly what kept leaving gaps). Lazy for the same reason the other charts
// are — recharts stays out of the initial bundle.
const EarningsOverTimeCard = dynamic(
  () =>
    import("./CreatorAnalyticsBands").then((m) => m.EarningsOverTimeCard),
  {
    ssr: false,
    loading: () => <div className="chart-card h-[280px]" aria-hidden="true" />,
  },
);
import {
  CalendarClock,
  CheckCircle2,
  AlertOctagon,
  Eye,
  Heart,
  DollarSign,
  TrendingUp,
  RefreshCw,
  Folders,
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
import type {
  TopVideo,
  TopVideosPage,
  DashboardCampaignOption,
} from "@/lib/community/dashboard-types";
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
import { formatHandle } from "@/lib/platform-display";
import {
  DASHBOARD_RANGE_TABS,
  type DashboardRangeKey,
  type DashboardRangeState,
  earningsSpanLabel,
  encodeDashboardRangeParams,
  parseDashboardRangeParams,
  rangeIsAllTime,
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
  /** Stack 2 retainer owed PER PAY CYCLE — deliberately NOT part of
   *  totalEarnings (which is video pay only). Optional so a cached/older
   *  payload degrades to "no retainer line" rather than NaN. */
  retainerPerCycle?: number;
  /**
   * Campaigns withheld from every figure on this page because ANOTHER
   * organisation owns them — only ever non-zero in a read-only "View as"
   * session. Disclosed to the viewer rather than silently subtracted: a tile
   * reading "$850" that really means "$850 of $7,805, the rest is a campaign
   * you may not see" is the number a human reads before approving a payout.
   * Optional so an older/cached payload degrades to "no disclosure".
   */
  hiddenCampaignCount?: number;
  /**
   * Whether the bound org's scope admits the creator's campaignless / personal
   * rows: true under a COMMUNITY "View as", false under a BRAND one, absent for
   * a normal self-session. Decides WHICH shortfall the disclosure states.
   */
  scopeAdmitsPersonalRows?: boolean;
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

/**
 * One card heading, one type role, for every state of this widget.
 *
 * RIPPLE x LINEAR redesign: the Instagram glyph that used to sit beside the
 * word "Instagram" is gone. Spec §8 rules out an icon that only repeats the
 * label next to it, and its glyph carried the one stray Tailwind blue left on
 * the page besides the real action. (The class name is not spelled out: the
 * scanner globs this file and does not parse comments.)
 */
function InsightsHeading({ handle }: { handle?: string }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-3">
      <h2 className="text-body-sm font-medium text-themed">
        Instagram (last 30 days)
      </h2>
      {handle ? (
        <span className="text-mono-data shrink-0 text-themed-dim">
          {formatHandle(handle)}
        </span>
      ) : null}
    </div>
  );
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

  // One header, three states. Was three near-identical copies of the same
  // icon/title/handle row.
  const header = (handle?: string) => (
    <div className="mb-4 flex items-center gap-2">
      <Instagram className="h-4 w-4 shrink-0 text-themed-muted" />
      <h2 className="text-heading-3 text-themed">Instagram (last 30 days)</h2>
      {handle && (
        <span className="ml-auto font-mono text-mono-data text-themed-muted">
          @{handle}
        </span>
      )}
    </div>
  );

  if (isLoading) {
    return (
      <Card className="p-5">
        <InsightsHeading />
        <div className="flex items-center justify-center py-8">
          <RippleLoader variant="inline" />
        </div>
      </div>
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
        <InsightsHeading />
        <div className="flex flex-col items-center justify-center gap-3 py-6 text-center">
          <p className="max-w-xs text-caption leading-relaxed text-themed-muted">
            Connect an Instagram Business account to see reach, engagement, and follower stats here.
          </p>
          <Link href={ACCOUNTS_SURFACE_PATH}>
            {/* Secondary, not filled: the one blue on this page is Refresh
                Views in the header (spec §6). */}
            <Button variant="secondary" size="sm">
              Connect Instagram
            </Button>
          </Link>
        </div>
      </div>
    );
  }

  if (errorMessage || data.accountInsights === null) {
    return (
      <Card className="p-5">
        <InsightsHeading handle={data.account.username} />
        <div className="py-4 text-center">
          <AlertOctagon
            className="mx-auto mb-2 h-5 w-5"
            style={{ color: "var(--color-warning)" }}
          />
          <p className="text-caption leading-relaxed text-themed-muted">
            {errorMessage ?? "Insights are temporarily unavailable. Try again in a few minutes."}
          </p>
        </div>
      </div>
    );
  }

  const insights = data.accountInsights;
  const reachTotal = sumSeries(insights.reach);
  const interactionsTotal = sumSeries(insights.totalInteractions);
  const profileTaps = insights.profileLinksTaps ?? 0;
  const netFollowers = insights.netFollowerChange ?? 0;

  // Net followers is the one SEMANTIC figure here: the direction of travel is
  // the information. It keeps its colour (now on the ok/danger tokens, which
  // clear 4.5:1 in both themes — emerald-500 measured 2.9:1 on the Day card)
  // AND its explicit sign, so the signal survives for anyone who can't
  // resolve the hue.
  const followerTone: StatTone =
    netFollowers > 0 ? "ok" : netFollowers < 0 ? "danger" : "neutral";
  const followerColor =
    netFollowers > 0
      ? "text-[var(--color-success)]"
      : netFollowers < 0
        ? "text-[var(--color-danger)]"
        : "text-themed";

  return (
    <Card className="p-5">
      <InsightsHeading handle={data.account.username} />

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          { icon: Eye, label: "Reach", value: fmtCompact(reachTotal) },
          { icon: Heart, label: "Engagement", value: fmtCompact(interactionsTotal) },
          { icon: MousePointerClick, label: "Profile Taps", value: fmtCompact(profileTaps) },
          {
            icon: Users,
            label: "Net Followers",
            value: `${netFollowers > 0 ? "+" : ""}${fmtCompact(netFollowers)}`,
            // Trend direction is SEMANTIC, so it keeps the success/danger
            // tokens (the same carve-out --chart-positive/--chart-negative
            // has in globals.css). Zero stays neutral.
            tone:
              netFollowers > 0
                ? "var(--chart-positive)"
                : netFollowers < 0
                  ? "var(--chart-negative)"
                  : undefined,
          },
        ].map((tile) => {
          const TileIcon = tile.icon;
          return (
            <div
              key={tile.label}
              className="rounded-md border border-themed bg-[var(--surface-secondary)] p-3"
            >
              <div className="mb-1 flex items-center gap-1.5 text-themed-muted">
                <TileIcon className="h-3.5 w-3.5 shrink-0" />
                <span className="text-label truncate">{tile.label}</span>
              </div>
              <p
                className="nums text-[18px] font-medium leading-none text-themed"
                style={tile.tone ? { color: tile.tone } : undefined}
              >
                {tile.value}
              </p>
            </div>
          );
        })}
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
    if (args.campaignId) params.set("campaignId", args.campaignId);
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
    async ({ offset, limit, campaignId }) => {
      const params = new URLSearchParams({
        offset: String(offset),
        limit: String(limit),
      });
      if (campaignId) params.set("campaignId", campaignId);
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
  const campaignOptions = useMemo<DashboardCampaignOption[]>(() => {
    const rows = (data?.campaigns ?? []) as { id?: string; name?: string }[];
    return rows
      .filter((r): r is { id: string; name: string } => Boolean(r?.id && r?.name))
      .map((r) => ({ id: r.id, name: r.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [data?.campaigns]);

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
      <div className="flex h-[50vh] items-center justify-center px-4">
        <Card className="w-full max-w-sm p-6 text-center">
          <AlertOctagon
            className="mx-auto mb-3 h-6 w-6"
            style={{ color: "var(--color-danger)" }}
            aria-hidden="true"
          />
          <h2 className="text-body-sm font-medium text-themed">
            Could not load analytics
          </h2>
          <p className="mt-1.5 text-caption leading-relaxed text-themed-muted">
            {error}
          </p>
          {/* The only action on this view, so it is the one filled accent. */}
          <Button
            variant="primary"
            size="sm"
            className="mt-4"
            onClick={() => window.location.reload()}
          >
            Try again
          </Button>
        </div>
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
      {/* Greeting + Actions */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div className="min-w-0">
          {/* The greeting recedes, the name carries. Inter throughout: the
              serif display italic this used to set the name in was the only
              non-UI face on a product screen (spec §3). */}
          <h1 className="text-heading-3 text-themed-muted">
            {getGreeting()},{" "}
            <span className="text-themed">
              {resolveGreetingName(impersonating, impersonatedName, session?.user?.name)}
            </span>
          </h1>
          <p className="mt-1 text-caption text-themed-muted">
            {gated
              ? "Complete your roadmap on Auto Poster to unlock your full dashboard."
              : "Here's your content performance overview."}
          </p>
          {onboardingIncomplete && (
            <p className="mt-1 text-label text-themed-dim">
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
                    variant="secondary"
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
                    {/* isLoading already renders the ripple spinner (Button.tsx) — a
                        second rotating RefreshCw here was a double-spinner bug. */}
                    {!isRefreshing && (
                      <span className="mr-2 inline-flex">
                        <RefreshCw className="h-4 w-4" />
                      </span>
                    )}
                    Refresh Views
                  </Button>
                  {showRefreshPulse && (
                    <motion.span
                      className="absolute inset-0 rounded-md border-2 border-[var(--color-success)]"
                      initial={{ opacity: 0.8, scale: 1 }}
                      animate={{ opacity: 0, scale: 1.5 }}
                      transition={{ duration: 0.6 }}
                      onAnimationComplete={() => setShowRefreshPulse(false)}
                    />
                  )}
                </div>
                <span className="text-mono-data text-themed-dim">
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
              <p className="text-label text-themed-dim">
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
          RIPPLE x LINEAR redesign. The blue-hue pass had already retired the
          amber Earnings cell and the green Posted cell, but it landed on SIX
          DIFFERENT BLUES in one row (blue-800/500/400/700/600 plus a violet
          retainer note) — which is the same defect wearing one hue. Under
          spec §6 blue is a flashlight, not a label colour: a plain count is
          not an action and not a state, so every icon here is now neutral.
          The one exception is Failed, which IS a state, and it only takes the
          danger token when the count is above zero.

          Hairlines run in BOTH axes via `gap-px` over a border-coloured
          grid: `divide-x` alone drew nothing between the stacked rows at
          390px, so six tiles ran together into one block on mobile. */}
      <Card
        data-tutorial="stat-cards"
        // Subtle range-refetch loading state (aria-busy + dimmed, the same
        // opacity treatment the section controls use while loading).
        aria-busy={isRangeLoading || undefined}
        className={`grid grid-cols-2 divide-x divide-y divide-[var(--hairline)] border border-[var(--hairline)] bg-[var(--surface)] transition-opacity duration-state ease-state sm:grid-cols-3 lg:grid-cols-6 ${
          isRangeLoading ? "opacity-60" : ""
        }`}
      >
        {/* CROSS-ORG DISCLOSURE. Every tile below is narrowed to the campaigns
            this session controls; say so instead of quietly reporting a
            smaller number as if it were the whole truth (owner, 2026-08-24).
            Self-hides when nothing is hidden. */}
        <HiddenCampaignDisclosure
          count={data.hiddenCampaignCount ?? 0}
          admitsPersonal={data.scopeAdmitsPersonalRows}
        />
        <div className="grid grid-cols-2 gap-px bg-[var(--glass-border)] sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: "Posted", value: data.totalPosted, icon: CheckCircle2 },
            { label: "Scheduled", value: data.scheduledCount, icon: CalendarClock },
            // publishedThisWeek counts posts published THROUGH Ripple (a
            // scheduling stat), while "Posted" covers the full account
            // history of every connected platform. The label makes that
            // scope explicit — and LABEL HONESTY: it reflects the active
            // page-level range (all-time keeps the historical trailing-7d
            // semantic, hence "(7d)").
            { label: viaRippleLabel(rangeKey), value: data.publishedThisWeek, icon: TrendingUp },
            { label: "Videos", value: data.platformPostCount, icon: Video },
            {
              label: "Earnings",
              value: data.totalEarnings,
              icon: DollarSign,
              prefix: "$",
              // A retainer accrues per PAY CYCLE, not per video, so it can't
              // be added into this lifetime/windowed video-pay figure without
              // making the headline systematically wrong. It rides alongside
              // as its own labelled line instead.
              note:
                (data.retainerPerCycle ?? 0) > 0
                  ? `+$${(data.retainerPerCycle ?? 0).toLocaleString("en-US", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })} / cycle retainer`
                  : null,
            },
            {
              label: "Failed",
              value: data.failedTotal,
              icon: AlertOctagon,
              // The one semantic cell: danger only when there is a failure.
              tone: data.failedTotal > 0 ? "var(--color-danger)" : undefined,
            },
          ].map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-2.5 bg-[var(--surface)] p-3"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon
                  className="h-4 w-4 shrink-0 text-themed-dim"
                  style={stat.tone ? { color: stat.tone } : undefined}
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="text-label truncate text-themed-muted">
                    {stat.label}
                  </p>
                  <p
                    className="nums truncate text-[18px] font-medium leading-tight text-themed 2xl:text-[20px]"
                    style={stat.tone ? { color: stat.tone } : undefined}
                  >
                    {stat.prefix ?? ""}
                    <AnimatedNumber value={stat.value} />
                  </p>
                  {stat.note && (
                    <p className="text-label truncate text-themed-dim">
                      {stat.note}
                    </p>
                  )}
                </div>
              </motion.div>
            );
          })}
        </div>
      </Card>

      {/* ── Instagram (last 30 days) widget ── */}
      <InstagramInsightsWidget />

      {/* ── Layout restructure (owner: "there are still these weird gaps" —
          #972 tried pairing a tall stack against a short one and gaps
          persisted). The fix is structural, not another spot-fix: cards of
          very different natural height no longer share a row. Each tall
          visual gets its own full-width row; short cards only ever pair with
          another short card of comparable height; the platform-mix trio
          stays homogeneous (same shared ChartCard, same fixed height) —
          the one grouping already proven gap-free elsewhere in this app. ── */}

      {/* Views by Campaign — full-width row. Was squeezed into a 3-of-5
          column sharing a row with a short right-hand stack; a line chart
          reads better with the whole content width anyway. */}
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
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-body-sm font-medium text-themed">
              Views by UGC Deal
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
            /* A creator with nothing posted yet lands here first, so the
               empty state says what will fill it rather than just naming the
               absence. THIS is the dashboard's one filled accent (spec §6):
               a creator with no campaign data has exactly one thing to do
               here, and it was rendering as a grey plate while blue sat on a
               section eyebrow and the heatmap legend. Refresh Views is a
               maintenance control and steps down to the ghost variant.

               It does NOT reserve the chart's 220px. Screenshot-checked at
               1440 and 390: keeping the full chart height turned the biggest
               card on a new creator's dashboard into 300px of void, which is
               the opposite of "one focal point per screen" — the focal point
               was the hole. An empty card should be short. */
            <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
              <Folders className="h-6 w-6 text-themed-dim" aria-hidden="true" />
              <p className="text-body-sm font-medium text-themed">
                No UGC deal data yet
              </p>
              <p className="max-w-xs text-caption leading-relaxed text-themed-muted">
                Views land here once a UGC deal of yours has published posts.
              </p>
              <Link href="/campaigns" className="mt-1">
                <Button variant="primary" size="sm">
                  Create a UGC deal
                </Button>
              </Link>
            </div>
          )}
        </Card>
      </motion.div>

      {/* Posting consistency (GitHub-style heatmap) — also full-width, own
          row. The 52-week grid now gets the whole content width instead of
          squeezing into 3-of-5 columns and relying on its own
          overflow-x-auto scroll on narrower viewports. */}
      <ConsistencyHeatmap />

      {/* ── Engagement & earnings — two "totals so far" cards, side by side.
          Engagement already shows an Earnings tile itself, so pairing the
          number with its own trend line is the natural read. `items-start`
          previously left them at their own natural heights — the visual-
          polish pass (owner: "weird spacing gap" around this section)
          found that assumption was stale: EarningsOverTimeCard's ChartCard
          shell (icon-chip header + fixed 220px body) runs ~60px taller than
          the plain stat-tile Engagement card, so `items-start` visibly
          misaligned their bottom edges. Default grid stretch (no
          `items-start`) + `h-full` on the Engagement card matches them;
          `content-center` on its tile grid centers the tiles in the extra
          height instead of leaving dead space under them. ── */}
      <div className="space-y-5">
        <SectionHeading eyebrow="Performance" title="Engagement & earnings" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Engagement — 4 graphical stat tiles (sparkline + delta on
              Views/Earnings; Likes/Comments degrade to value-only, no
              per-day series exists for either — see EngagementCard.tsx's
              header). Self-contained (owns its own motion.div/Card/delay),
              matching EarningsOverTimeCard's pattern below. `range`/
              `rangePending` are the SAME `win`/`customPending` the tile
              VALUES already follow — the sparklines used to hardcode 30 days
              underneath an all-time number. */}
          <EngagementCard
            totalViews={data.totalViews}
            totalLikes={data.totalLikes}
            totalComments={data.totalComments}
            totalEarnings={data.totalEarnings}
            delay={0.05}
            range={win}
            rangePending={customPending}
          />

          {/* Earnings over time — self-fetching, lazy-loaded; keyed by
              refreshNonce like CreatorAnalyticsBands so a manual Refresh
              re-pulls it too. `range`/`rangePending`/`earningsSpan` are the
              SAME `win`/`customPending`/`rangeKey` every other windowed
              fetch on this page uses (owner: "the pie chart components…
              are not really changing when the time range is changing" —
              this card used to hardcode window=30d + "last 30 days"
              regardless). See CreatorAnalyticsBands.tsx for the shared
              fetch hook. */}
          <EarningsOverTimeCard
            key={`earnings-over-time-${refreshNonce}`}
            delay={0.1}
            range={win}
            rangePending={customPending}
            earningsSpan={earningsSpanLabel(rangeKey)}
            allTime={rangeIsAllTime(rangeKey)}
          />
        </div>
      </div>

      {/* ── Platform mix (owner: "bring them over… only for the creator and
          their metrics instead") ── "Views by platform" + "Videos by
          platform" + "View distribution" — three cards on the SAME shared
          ChartCard at the SAME fixed height, one row. This is the identical
          pattern the brand/community trio already proves gap-free (same
          component, same height, same grid) — see CreatorAnalyticsBands.tsx.
          NO Earnings card here (moved above, next to Engagement). NO
          Posting-cadence card (owner 2026-07-23: it duplicated the
          ConsistencyHeatmap posting-consistency widget above). `range`/
          `rangePending` are the SAME `win`/`customPending` every other
          windowed fetch on this page uses (owner: "the pie chart
          components… are not really changing when the time range is
          changing" — this trio used to hardcode window=30d regardless).
          Keyed by refreshNonce so a manual Refresh re-pulls it. */}
      <CreatorAnalyticsBands
        key={`bands-${refreshNonce}`}
        range={win}
        rangePending={customPending}
        span={earningsSpanLabel(rangeKey)}
        allTime={rangeIsAllTime(rangeKey)}
      />

      {/* ── Top Videos + Latest Posts (owner correction 2026-07-20) ──
          The SHARED brand/community sections — NOT creator-custom modules —
          rerouted to the creator-scoped endpoints (/api/dashboard/top-videos,
          /api/dashboard/latest-posts). Same side-by-side two-smaller-blocks
          layout as the brand + community dashboards; the wrapper keeps the
          `recent-activity` tutorial anchor (app/onboarding/brand targets it). */}
      <div data-tutorial="recent-activity">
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
            campaignOptions={campaignOptions}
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
            campaignOptions={campaignOptions}
          />
        </div>
      </div>
        </>
      )}
    </div>
  );
}
