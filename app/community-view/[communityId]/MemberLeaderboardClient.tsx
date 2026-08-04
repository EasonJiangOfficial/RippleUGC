"use client";

/**
 * CREATOR-FACING community leaderboard (client).
 *
 * Renders the ranked-by-views leaderboard of a creator's PEERS, with the
 * viewer's own row highlighted ("You"). Tapping a member expands their video
 * grid (thumbnails + per-video views/engagement) and a metric breakdown
 * (avg views, cadence, engagement rate, followers, platforms).
 *
 * NO money anywhere — the API never sends earnings and this view never renders
 * any. Data is fetched from the member-guarded
 * `GET /api/community/[communityId]/members-view` (no @/lib/community barrel
 * import — client uses API calls only). See docs/plans/community-feature.md.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Avatar } from "@/components/ui/Avatar";
import { StatCard } from "@/components/ui/StatCard";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import { BrandThemeStyle } from "@/components/brand/BrandThemeStyle";
import { motion, AnimatePresence } from "framer-motion";
import {
  Trophy,
  Eye,
  Video,
  Users,
  Heart,
  Activity,
  CalendarClock,
  UserPlus,
  ChevronDown,
  AlertCircle,
} from "lucide-react";
import type {
  MemberLeaderboardRow,
  MemberVideo,
  MemberViewResponse,
} from "@/lib/community/member-view/types";
import type { DashboardWindow } from "@/lib/community/dashboard-types";
import { MemberHeroKpiRow } from "./charts/MemberHeroKpiRow";

/**
 * The recharts-heavy money-free chart bundle (Trends · Creators · Content) is
 * lazy-loaded with `ssr: false` so recharts stays out of the initial paint — the
 * header, hero KPIs, and leaderboard render immediately while it hydrates.
 */
const MemberDashboardCharts = dynamic(
  () => import("./charts/MemberDashboardCharts"),
  {
    ssr: false,
    // STATIC placeholders. `.skeleton-shimmer` is an infinite CSS sweep, and
    // V2.1 motion is an event, never an ambience (the same call ui/StatCard's
    // `loading` state makes).
    loading: () => (
      <div className="space-y-5" aria-busy="true" aria-label="Loading charts">
        <div className="chart-card h-[372px] bg-[var(--surface-secondary)]" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="chart-card h-[292px] bg-[var(--surface-secondary)]" />
          ))}
        </div>
      </div>
    ),
  },
);

function fmtNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return Math.round(n).toLocaleString();
}

function fmtPct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function fmtCadence(perWeek: number): string {
  if (perWeek <= 0) return "-";
  if (perWeek < 1) return `${perWeek.toFixed(1)}/wk`;
  return `${perWeek.toFixed(1)}/wk`;
}

/**
 * Rank marker. Medals on 1/2/3 stay — they are CONTENT, the same treatment the
 * shared `RankedCreatorRows` gives the dashboards. Everything below 3rd is a
 * mono numeral on a hairline plate: an identifier in the data voice, square,
 * not a grey bubble.
 */
function RankBadge({ rank }: { rank: number }) {
  if (rank <= 3) {
    const medal = ["\u{1F947}", "\u{1F948}", "\u{1F949}"][rank - 1];
    const ordinal = ["1st", "2nd", "3rd"][rank - 1];
    return (
      <span className="w-7 text-center text-lg" title={`${ordinal} place`}>
        {medal}
      </span>
    );
  }
  return (
    <span className="flex h-7 w-7 shrink-0 items-center justify-center border border-[var(--hairline)] font-mono text-mono-data tabular-nums text-themed-muted">
      {rank}
    </span>
  );
}

/** One labelled metric in the expanded member breakdown. */
function MetricChip({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon: typeof Eye;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 border border-[var(--hairline)] bg-[var(--surface)] px-3 py-2">
      <Icon className="h-3.5 w-3.5 shrink-0 text-themed-dim" />
      <div className="min-w-0">
        <p className="font-mono text-micro uppercase leading-tight text-themed-muted">
          {label}
        </p>
        <p className="mt-0.5 font-mono text-mono-data font-medium leading-tight tabular-nums text-themed">
          {value}
        </p>
      </div>
    </div>
  );
}

function VideoCard({ video }: { video: MemberVideo }) {
  return (
    <div className="flex flex-col overflow-hidden border border-[var(--hairline)] bg-[var(--surface)]">
      <div className="relative aspect-[9/16] bg-[var(--surface-secondary)]">
        <PostThumbnail
          src={video.thumbnailUrl}
          alt={video.caption ?? "Video"}
          imgClassName="absolute inset-0 w-full h-full object-cover"
          fallback={
            <div className="absolute inset-0 flex items-center justify-center">
              <Video className="w-6 h-6 text-themed-dim" />
            </div>
          }
        />
        {/* Sits ON the artwork, so it keeps an opaque plate of its own rather
            than a token surface — the thumbnail behind it is arbitrary. */}
        <span className="absolute left-1.5 top-1.5 bg-[var(--loud)] px-1.5 py-0.5 font-mono text-micro uppercase text-[var(--loud-text)]">
          {video.platform}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2 p-2 font-mono text-mono-data tabular-nums">
        <span className="flex items-center gap-1 font-medium text-themed">
          <Eye className="h-3 w-3 text-themed-dim" />
          {fmtNum(video.views)}
        </span>
        <span className="flex items-center gap-1 text-themed-muted">
          <Heart className="h-3 w-3 text-themed-dim" />
          {fmtPct(video.engagementRate)}
        </span>
      </div>
    </div>
  );
}

function MemberRow({
  row,
  expanded,
  onToggle,
}: {
  row: MemberLeaderboardRow;
  expanded: boolean;
  onToggle: () => void;
}) {
  // Selection reads exactly as the spec's table selection does: the `sel` tint
  // plus a 2px Klein edge inset on the leading side. No ring, no offset plate.
  const viewerEdge = row.isViewer
    ? "bg-[var(--sel)] shadow-[inset_2px_0_0_var(--color-primary)]"
    : "";
  return (
    <div className={viewerEdge}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
      >
        <RankBadge rank={row.rank} />
        <Avatar name={row.name} src={row.image} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-body-sm font-medium text-themed">
              {row.name ?? "Creator"}
            </p>
            {row.isViewer && (
              // Tag variant: 1px current-colour border, 2px radius, transparent
              // fill — never a filled pill (visual spec § Status).
              <span className="shrink-0 rounded-sm border border-current px-1.5 py-px font-mono text-micro uppercase text-[var(--link)]">
                You
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-3 text-xs text-themed-dim">
            <span className="flex items-center gap-1">
              <Video className="h-3 w-3" />
              <span className="font-mono tabular-nums">{row.videoCount}</span>{" "}
              videos
            </span>
            {row.platforms.length > 0 && (
              <span className="truncate font-mono">{row.platforms.join(" · ")}</span>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 font-mono text-body-sm font-medium tabular-nums text-themed">
          <Eye className="h-3.5 w-3.5 text-themed-dim" />
          {fmtNum(row.totalViews)}
        </div>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-themed-dim transition-transform duration-state ease-state ${
            expanded ? "rotate-180" : ""
          }`}
        />
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="overflow-hidden"
          >
            <div className="px-4 pb-4 pt-1 space-y-4 border-t border-themed">
              {/* Metric breakdown */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 pt-3">
                <MetricChip
                  label="Avg views"
                  value={fmtNum(row.avgViews)}
                  icon={Eye}
                />
                <MetricChip
                  label="Engagement"
                  value={fmtPct(row.engagementRate)}
                  icon={Activity}
                />
                <MetricChip
                  label="Cadence"
                  value={fmtCadence(row.postsPerWeek)}
                  icon={CalendarClock}
                />
                <MetricChip
                  label="Followers"
                  value={fmtNum(row.followers)}
                  icon={UserPlus}
                />
                <MetricChip
                  label="Videos"
                  value={fmtNum(row.videoCount)}
                  icon={Video}
                />
              </div>

              {/* Video grid */}
              {row.videos.length === 0 ? (
                <p className="text-xs text-themed-dim italic">
                  No videos synced yet.
                </p>
              ) : (
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                  {row.videos.slice(0, 12).map((video) => (
                    <VideoCard key={video.id} video={video} />
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function MemberLeaderboardClient({
  communityId,
}: {
  communityId: string;
}) {
  const [data, setData] = useState<MemberViewResponse | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [window, setWindow] = useState<DashboardWindow>("30d");
  // Monotonic request id so a slow earlier window fetch can't overwrite a newer
  // one (rapid 30d↔90d toggling): only the latest request applies its result.
  const requestIdRef = useRef(0);
  // True only once the viewer's row has been auto-expanded — so a window-toggle
  // refetch doesn't yank the user back to their own row mid-browse.
  const didAutoExpandRef = useRef(false);

  const fetchData = useCallback(
    (w: DashboardWindow) => {
      if (!communityId) return;
      const reqId = ++requestIdRef.current;
      setIsLoading(true);
      setError(null);

      fetch(`/api/community/${communityId}/members-view?window=${w}`)
        .then(async (res) => {
          if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as {
              error?: string;
            };
            throw new Error(body.error ?? "Failed to load community");
          }
          return res.json() as Promise<MemberViewResponse>;
        })
        .then((payload) => {
          if (reqId !== requestIdRef.current) return; // superseded by a newer toggle
          setData(payload);
          // Auto-expand the viewer's own row ONCE (first load) so they see their
          // breakdown first; a window refetch leaves their current selection.
          if (!didAutoExpandRef.current) {
            const me = payload.leaderboard.find((r) => r.isViewer);
            setExpandedId(me?.creatorId ?? null);
            didAutoExpandRef.current = true;
          }
        })
        .catch((err: unknown) => {
          if (reqId !== requestIdRef.current) return; // stale failure — ignore
          setError(
            err instanceof Error ? err.message : "Failed to load community",
          );
        })
        .finally(() => {
          if (reqId === requestIdRef.current) setIsLoading(false);
        });
    },
    [communityId],
  );

  // When the viewer navigates to a DIFFERENT community, re-arm the one-time
  // auto-expand and drop any manually-chosen row from the prior community —
  // otherwise the new community skips auto-expanding the viewer's row and a
  // stale `expandedId` carries over.
  useEffect(() => {
    didAutoExpandRef.current = false;
    setExpandedId(null);
    // Drop the prior community's payload + error so a NEW community that fails
    // to load shows the full-screen error (via `error && !data`) instead of
    // keeping the previous community's name/dashboard/leaderboard on screen.
    setData(null);
    setError(null);
  }, [communityId]);

  useEffect(() => {
    fetchData(window);
  }, [fetchData, window]);

  // The trend toggle drives off the LOADED window (`dashboard.trends.window`),
  // which can diverge from the requested `window` state after a FAILED toggle
  // (the failed request leaves `window` on its target while the data — and so
  // the toggle — still shows the last-loaded window). When the user re-clicks,
  // the chart hands us the SAME value already in `window`; a bare `setWindow`
  // would be a no-op (React bails on identical state) so the effect would never
  // refetch and the error could never clear. Detect that case and refetch
  // directly so a re-click always retries.
  const handleWindowChange = useCallback(
    (next: DashboardWindow) => {
      if (next === window) {
        fetchData(next);
      } else {
        setWindow(next);
      }
    },
    [window, fetchData],
  );

  const leaderboard = useMemo(() => data?.leaderboard ?? [], [data]);

  if (isLoading && !data) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <RippleLoader
          variant="inline"
          hideLabel
          color="current"
          label="Loading community"
          size={48}
          className="text-themed-dim"
        />
      </div>
    );
  }

  // FULL-SCREEN error ONLY on the initial-load failure (no data yet). A failed
  // window toggle AFTER a successful first load must NOT wipe the dashboard —
  // we keep `data` on screen and surface that error inline near the toggle
  // (see the `error && data` banner below). This is why the guard checks
  // `!data`, not just `error`.
  if (error && !data) {
    return (
      <div className="mx-auto max-w-md py-16">
        <div className="space-y-3 border border-[var(--hairline)] bg-[var(--surface)] p-8 text-center">
          <AlertCircle className="mx-auto h-10 w-10 text-[var(--color-danger)]" />
          <p className="text-heading-3 text-themed">{error}</p>
          <p className="text-body-sm text-themed-muted">
            You can only view communities you belong to.
          </p>
        </div>
      </div>
    );
  }

  if (!data) return null;

  const dashboard = data.dashboard;
  // Owner hid community-WIDE analytics (server withholds hero totals, dashboard
  // bands, and the peer leaderboard). Drop those surfaces; keep the member's OWN
  // rank ("You're #N of M"). Server-enforced — this is the matching UI, not the
  // security boundary.
  const analyticsHidden = data.communityAnalyticsHidden === true;

  // 1–2 letter initials for the generated monogram shown when the community
  // org has no uploaded logo, so the header is never logo-less.
  const communityMonogram =
    (data.communityName ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w.charAt(0))
      .join("")
      .toUpperCase() || "?";

  return (
    <div className="mx-auto max-w-6xl space-y-10">
      {/* Community brand theme (colors only — the sidebar keeps the RIPPLE
          logo, unlike the community-leader login). Scoped to this page's
          lifetime: unmounting on navigation restores the default styling.
          `?? null` tolerates cached/older payloads without the field. */}
      <BrandThemeStyle colors={data.theme ?? null} />
      {/* Header. The eyebrow sits ABOVE PageHeader rather than inside it —
          PageHeader carries title/description/icon/actions only, and a
          back-link/eyebrow is the page's own business (see its docblock). */}
      <div>
        <p className="mb-2 font-mono text-micro uppercase text-[var(--link)]">
          {analyticsHidden ? "Your standing" : "Community analytics"}
        </p>
        <PageHeader
          title={
            <span className="flex items-center gap-3">
              {/* Leader-uploaded logo beside the org name (mirrors
                  BrandSidebar's brandLogo chip). Absent/failed logo → the
                  generated monogram plate. */}
              {data.communityLogo ? (
                <img
                  src={data.communityLogo}
                  alt={`${data.communityName} logo`}
                  className="h-11 w-11 shrink-0 border border-[var(--hairline)] object-contain"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.display = "none";
                  }}
                />
              ) : (
                <span
                  className="flex h-11 w-11 shrink-0 items-center justify-center border border-[var(--accent-fill-border)] bg-[var(--accent-fill)] font-mono text-base font-medium text-[var(--accent-fill-label)]"
                  role="img"
                  aria-label={`${data.communityName} logo`}
                >
                  {communityMonogram}
                </span>
              )}
              <span className="min-w-0">{data.communityName}</span>
            </span>
          }
          description={
            <>
              See how you rank against other creators in this community.
              {data.viewerRank != null && (
                <>
                  {" "}
                  You&rsquo;re{" "}
                  <span className="font-mono font-medium tabular-nums text-themed">
                    #{data.viewerRank}
                  </span>{" "}
                  of{" "}
                  <span className="font-mono tabular-nums">
                    {data.totalMembers}
                  </span>
                  .
                </>
              )}
            </>
          }
        />
      </div>

      {/* Hero KPI row (Members · Videos · Views — NO earnings). Rich variant when
          the money-free dashboard bundle is present; falls back to the simple
          stat cards on the defensive empty-community path. Entirely HIDDEN when
          the owner withheld community-wide analytics (these ARE community-wide
          totals — only the member's own rank above stays). */}
      {!analyticsHidden &&
        (dashboard ? (
          <MemberHeroKpiRow hero={dashboard.hero} />
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <StatCard label="Members" value={fmtNum(data.totalMembers)} icon={Users} />
            <StatCard label="Videos" value={fmtNum(data.totalVideos)} icon={Video} />
            <StatCard label="Total views" value={fmtNum(data.totalViews)} icon={Eye} />
          </div>
        ))}

      {/* Inline window-toggle error. When a 30d/90d refetch FAILS but we already
          have a loaded dashboard, we keep the data visible and show this small
          banner near the toggle instead of replacing the whole screen with the
          full-screen error. `error && data` is the "failed refetch over good
          data" case (the initial-load failure is handled by the full-screen
          guard above, which only fires when there is no data). */}
      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 border border-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-4 py-2.5 text-body-sm text-[var(--color-danger)]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>
            Couldn&rsquo;t update the trend window ({error}). Showing the last
            loaded data.
          </span>
        </div>
      )}

      {/* The money-free dashboard bands (Trends · Creators · Content) — lazy
          recharts bundle. The 30d/90d toggle lives on the Trends heading inside
          this module (it scopes the trend series only). NO Campaigns band, NO
          earnings anywhere. */}
      {dashboard && (
        <MemberDashboardCharts
          trends={dashboard.trends}
          creators={dashboard.creators}
          content={dashboard.content}
          // Drive the toggle from the LOADED window (not the requested `window`
          // state) so a failed 30d/90d refetch can't highlight the new range
          // while the charts/subtitles still show the old series — they stay in
          // sync because both come from `dashboard.trends`.
          window={dashboard.trends.window}
          onWindowChange={handleWindowChange}
          isRefreshing={isLoading}
        />
      )}

      {/* Leaderboard — the ranked peer table (every peer's views/cadence/etc).
          Community-wide by nature, so HIDDEN entirely when the owner withheld
          community analytics (the server also sends leaderboard:[] then). */}
      {!analyticsHidden &&
        (leaderboard.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No members with content yet"
            description="You're early. As soon as anyone in this community publishes a video, the ranking fills in here."
          />
        ) : (
          <div className="overflow-hidden border border-[var(--hairline)] bg-[var(--surface)]">
            <div className="flex items-center gap-2 border-b border-[var(--border-strong)] px-5 py-3">
              <Trophy className="h-4 w-4 text-[var(--color-warning)]" />
              <h2 className="font-mono text-micro uppercase text-themed-muted">
                Leaderboard, ranked by views
              </h2>
            </div>
            <div className="divide-y divide-[var(--hairline)]">
              {leaderboard.map((row) => (
                <MemberRow
                  key={row.creatorId}
                  row={row}
                  expanded={expandedId === row.creatorId}
                  onToggle={() =>
                    setExpandedId((cur) =>
                      cur === row.creatorId ? null : row.creatorId,
                    )
                  }
                />
              ))}
            </div>
          </div>
        ))}
    </div>
  );
}
