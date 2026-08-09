"use client";

/**
 * CREATOR-FACING community view (client).
 *
 * Renders, for a member: their OWN rank + stats card, the community-WIDE
 * money-free dashboard (hero KPIs · trends · platform mix), and a NAMES-ONLY
 * roster of the community.
 *
 * ONE LOOK ACROSS BOTH SIDES (owner, 2026-08-08, on a screenshot: "why does
 * the student view of the community dashboard leaderboard thing look different
 * than the team member view"). It looked different because it WAS different.
 * The rank marker is now the SHARED `components/leaderboard/shared` RankBadge —
 * this file used to fork it into emoji medals — and platform names go through
 * the SHARED community label map rather than being printed as the raw Prisma
 * enum ("INSTAGRAM · TIKTOK · YOUTUBE" on a customer's screen).
 *
 * NO PEER ANALYTICS (owner, 2026-08-08: "on student view can you remove them
 * being able to see the other members analytics?"). This used to be a ranked
 * peer leaderboard where tapping any member expanded their video grid and a
 * metric breakdown (avg views, cadence, engagement rate, followers, platforms).
 * That data is now withheld by the SERVER — the payload's `roster` entries
 * carry identity fields only — so this component has nothing to hide and
 * nothing to expand: a client-side hide would not have been privacy, the bytes
 * would still have been in the response. The member's own numbers survive on
 * `viewerStats`.
 *
 * NO money anywhere — the API never sends earnings and this view never renders
 * any. Data is fetched from the member-guarded
 * `GET /api/community/[communityId]/members-view` (no @/lib/community barrel
 * import — client uses API calls only). See docs/plans/community-feature.md.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import { BrandThemeStyle } from "@/components/brand/BrandThemeStyle";
// The SHARED rank marker — the same component the team/staff leaderboard rows
// render. This view used to keep a private fork that painted emoji medals; see
// the docblock on RankBadge for why one concept now has one implementation.
import { RankBadge } from "@/components/leaderboard/shared";
// The community platform label map (the one app/community/dashboard/charts/*
// already uses, now in its pure module so importing it does not drag the lazy
// recharts bundle into the initial paint).
import { platformLabel } from "@/lib/community/platform-labels";
import {
  Trophy,
  Eye,
  Video,
  Users,
  Heart,
  Activity,
  CalendarClock,
  UserPlus,
  AlertCircle,
} from "lucide-react";
import type {
  MemberLeaderboardRow,
  MemberRosterEntry,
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
    loading: () => (
      <div className="space-y-5">
        <div className="chart-card skeleton-shimmer h-[372px]" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="chart-card skeleton-shimmer h-[292px]" />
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

const AVATAR_SIZE: Record<8 | 10, string> = {
  8: "w-8 h-8",
  10: "w-10 h-10",
};

function Avatar({
  name,
  image,
  size = 8,
}: {
  name: string | null;
  image: string | null;
  size?: 8 | 10;
}) {
  const dim = AVATAR_SIZE[size];
  if (image) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={image}
        alt={name ?? "Member"}
        className={`${dim} rounded-full object-cover`}
      />
    );
  }
  return (
    <div
      className={`${dim} rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted`}
    >
      {(name ?? "?")[0]?.toUpperCase()}
    </div>
  );
}

function StatCard({
  label,
  value,
  icon: Icon,
  color,
}: {
  label: string;
  value: number;
  icon: typeof Users;
  color: string;
}) {
  return (
    <div className="surface-secondary rounded-lg p-4 flex items-center gap-3">
      <div className={`shrink-0 ${color}`}>
        <Icon className="w-4 h-4" />
      </div>
      <div>
        <p className="text-xs text-themed-dim">{label}</p>
        <p className="text-xl font-semibold text-themed tabular-nums">
          {fmtNum(value)}
        </p>
      </div>
    </div>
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
    <div className="surface-secondary rounded-lg px-3 py-2 flex items-center gap-2 min-w-0">
      <Icon className="w-3.5 h-3.5 text-themed-dim shrink-0" />
      <div className="min-w-0">
        <p className="text-[11px] text-themed-dim leading-tight">{label}</p>
        <p className="text-sm font-semibold text-themed tabular-nums leading-tight">
          {value}
        </p>
      </div>
    </div>
  );
}

function VideoCard({ video }: { video: MemberVideo }) {
  return (
    <div className="surface-secondary rounded-lg overflow-hidden flex flex-col">
      <div className="aspect-[9/16] bg-[var(--surface-secondary)] relative">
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
        {/* Same defect as the platforms line below, same fix: the community
            LEADER's identical chip (charts/ContentSection) already renders
            `PLATFORM_LABELS[video.platform]`, this one printed the raw enum.
            The chip stays micro-caps (a small, quiet, non-interactive label),
            but the STRING is now the human label, so a platform whose label
            differs from its enum renders correctly instead of leaking the
            column value. */}
        <span className="absolute top-1.5 left-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white">
          {platformLabel(video.platform)}
        </span>
      </div>
      <div className="p-2 flex items-center justify-between gap-2 text-xs">
        <span className="flex items-center gap-1 text-themed font-semibold tabular-nums">
          <Eye className="w-3 h-3 text-themed-dim" />
          {fmtNum(video.views)}
        </span>
        <span className="flex items-center gap-1 text-themed-muted tabular-nums">
          <Heart className="w-3 h-3 text-themed-dim" />
          {fmtPct(video.engagementRate)}
        </span>
      </div>
    </div>
  );
}

/**
 * The viewer's OWN stats — the one member row that still carries metrics.
 *
 * PEER-ANALYTICS PRIVACY (owner, 2026-08-08): this replaced the expandable
 * PEER leaderboard rows. Peers now arrive as identity-only roster entries
 * (`MemberRosterEntry`) with no metric fields at all, so there is nothing about
 * another member to expand into. This card is fed by `viewerStats`, which the
 * server fills from the viewer's own row only.
 */
function ViewerStatsCard({ row }: { row: MemberLeaderboardRow }) {
  // De-duped because two raw values can share one label (and a payload may
  // repeat a platform); `platformLabel` falls back to the raw value so a NEW,
  // unmapped platform reads oddly rather than disappearing from the list.
  const platformNames = Array.from(new Set(row.platforms.map(platformLabel)));
  return (
    <GlassCard className="p-0 overflow-hidden">
      <div className="px-5 py-4 border-b border-themed flex items-center gap-2">
        <Trophy className="w-4 h-4 text-amber-500" />
        <h2 className="text-sm font-semibold text-themed">Your stats</h2>
      </div>

      <div className="p-4 space-y-4">
        <div className="flex items-center gap-3">
          <RankBadge rank={row.rank} />
          <Avatar name={row.name} image={row.image} size={10} />
          <div className="flex-1 min-w-0">
            {/* No "You" badge here — the card is titled "Your stats" and the
                badge lives on the viewer's ROSTER entry, so exactly one renders. */}
            <p className="text-sm font-semibold text-themed truncate">
              {row.name ?? "You"}
            </p>
            <div className="flex items-center gap-3 text-xs text-themed-dim mt-0.5">
              <span className="flex items-center gap-1">
                <Video className="w-3 h-3" />
                {row.videoCount} videos
              </span>
              {platformNames.length > 0 && (
                // HUMAN labels, not the raw Prisma enum. This line used to be
                // `row.platforms.join(" · ")`, which printed
                // "INSTAGRAM · TIKTOK · YOUTUBE" — a database value, shouted,
                // on a customer's screen, while every other community surface
                // rendered "Instagram · TikTok · YouTube" through the shared
                // map.
                <span className="truncate">{platformNames.join(" · ")}</span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-sm font-semibold text-themed shrink-0">
            <Eye className="w-3.5 h-3.5 text-themed-dim" />
            {fmtNum(row.totalViews)}
          </div>
        </div>

        {/* Metric breakdown — the viewer's own numbers only. */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          <MetricChip label="Avg views" value={fmtNum(row.avgViews)} icon={Eye} />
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

        {/* The viewer's own videos. */}
        {row.videos.length === 0 ? (
          <p className="text-xs text-themed-dim italic">No videos synced yet.</p>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
            {row.videos.slice(0, 12).map((video) => (
              <VideoCard key={video.id} video={video} />
            ))}
          </div>
        )}
      </div>
    </GlassCard>
  );
}

/**
 * One roster entry: avatar + name (+ the "You" badge on the viewer's own).
 * Deliberately NOT a button — there is nothing to drill into, because the
 * payload carries no peer metrics to show.
 */
function RosterRow({ entry }: { entry: MemberRosterEntry }) {
  return (
    <div
      data-testid="roster-row"
      className={`flex items-center gap-3 rounded-xl px-4 py-3 ${
        entry.isViewer ? "bg-[var(--primary)]/5" : ""
      }`}
    >
      <Avatar name={entry.name} image={entry.image} size={10} />
      <div className="flex-1 min-w-0 flex items-center gap-2">
        <p className="text-sm font-semibold text-themed truncate">
          {entry.name ?? "Creator"}
        </p>
        {entry.isViewer && (
          <span className="rounded-full bg-[var(--primary)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
            You
          </span>
        )}
      </div>
    </div>
  );
}

export function MemberLeaderboardClient({
  communityId,
}: {
  communityId: string;
}) {
  const [data, setData] = useState<MemberViewResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [window, setWindow] = useState<DashboardWindow>("30d");
  // Monotonic request id so a slow earlier window fetch can't overwrite a newer
  // one (rapid 30d↔90d toggling): only the latest request applies its result.
  const requestIdRef = useRef(0);
  // (The old one-time "auto-expand the viewer's row" bookkeeping is gone with
  // the expandable peer rows: the viewer's own stats now render as their own
  // card, always open, and peers have nothing to expand into.)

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

  // When the viewer navigates to a DIFFERENT community, drop the prior
  // community's payload + error so a NEW community that fails to load shows the
  // full-screen error (via `error && !data`) instead of keeping the previous
  // community's name/dashboard/roster on screen.
  useEffect(() => {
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

  // Identity-only roster (`?? []` also tolerates a cached/older payload that
  // still carried the removed `leaderboard` key — it renders as an empty
  // roster, never as peer metrics).
  const roster = useMemo(() => data?.roster ?? [], [data]);
  const viewerStats = data?.viewerStats ?? null;

  if (isLoading && !data) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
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
      <div className="max-w-md mx-auto py-16">
        <GlassCard className="p-8 text-center space-y-3">
          <AlertCircle className="w-10 h-10 mx-auto text-red-400" />
          <p className="text-themed font-semibold">{error}</p>
          <p className="text-sm text-themed-muted">
            You can only view communities you belong to.
          </p>
        </GlassCard>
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
    <div className="space-y-10 animate-in fade-in slide-in-from-bottom-4 duration-500 max-w-6xl mx-auto">
      {/* Community brand theme (colors only — the sidebar keeps the RIPPLE
          logo, unlike the community-leader login). Scoped to this page's
          lifetime: unmounting on navigation restores the default styling.
          `?? null` tolerates cached/older payloads without the field. */}
      <BrandThemeStyle colors={data.theme ?? null} />
      {/* Header */}
      <div>
        <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-blue-600 dark:text-blue-400">
          {analyticsHidden ? "Your standing" : "Community analytics"}
        </p>
        {/* Leader-uploaded logo beside the org name (mirrors BrandSidebar's
            brandLogo chip). Absent/failed logo → name-only fallback. */}
        <div className="flex items-center gap-3">
          {data.communityLogo ? (
            <img
              src={data.communityLogo}
              alt={`${data.communityName} logo`}
              className="h-11 w-11 shrink-0 rounded-xl object-contain shadow-sm ring-1 ring-black/5 dark:ring-white/10"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = "none";
              }}
            />
          ) : (
            <div
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--primary)] text-lg font-bold text-white shadow-sm ring-1 ring-black/5 dark:ring-white/10"
              role="img"
              aria-label={`${data.communityName} logo`}
            >
              {communityMonogram}
            </div>
          )}
          <h1 className="text-3xl sm:text-4xl font-bold leading-[1.05] tracking-tight text-themed">
            {data.communityName}
          </h1>
        </div>
        <p className="mt-1.5 text-sm text-themed-muted">
          {/* Copy follows the payload: a member sees their OWN standing and the
              community-wide picture, never another member's numbers. */}
          Your standing and this community&rsquo;s overall reach.
          {data.viewerRank != null && (
            <>
              {" "}
              You&rsquo;re{" "}
              <span className="font-semibold text-themed">
                #{data.viewerRank}
              </span>{" "}
              of {data.totalMembers}.
            </>
          )}
        </p>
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
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <StatCard
              label="Members"
              value={data.totalMembers}
              icon={Users}
              color="text-blue-700 dark:text-blue-300"
            />
            <StatCard
              label="Videos"
              value={data.totalVideos}
              icon={Video}
              color="text-blue-500"
            />
            <StatCard
              label="Total Views"
              value={data.totalViews}
              icon={Eye}
              color="text-emerald-500"
            />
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
          className="flex items-center gap-2 rounded-lg border border-red-400/40 bg-red-500/10 px-4 py-2.5 text-sm text-red-600 dark:text-red-300"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>
            Couldn&rsquo;t update the trend window ({error}). Showing the last
            loaded data.
          </span>
        </div>
      )}

      {/* The money-free, peer-free dashboard bands (Trends · Platform mix) —
          lazy recharts bundle. The 30d/90d toggle lives on the Trends heading
          inside this module (it scopes the trend series only). NO Campaigns
          band and NO earnings anywhere; NO Creators band and NO top-videos grid
          either (both rank/name PEERS — the server no longer builds them). */}
      {dashboard && (
        <MemberDashboardCharts
          trends={dashboard.trends}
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

      {/* The viewer's OWN stats. Community-wide analytics off → the server sends
          viewerStats:null and only the "#N of M" line above survives. */}
      {!analyticsHidden && viewerStats && <ViewerStatsCard row={viewerStats} />}

      {/* Members — a NAMES-ONLY roster. The peer leaderboard (every peer's
          views / avg views / cadence / engagement / followers / videos) was
          removed at the SERVER (owner, 2026-08-08: "remove them being able to
          see the other members analytics"), so this list has no metrics to
          render: the payload simply doesn't contain any. Still hidden entirely
          when the owner withheld community analytics (the server also sends
          roster:[] then), matching the previous behavior of that flag. */}
      {!analyticsHidden && (
      <GlassCard className="p-0 overflow-hidden">
        <div className="px-5 py-4 border-b border-themed flex items-center gap-2">
          <Users className="w-4 h-4 text-blue-500" />
          <h2 className="text-sm font-semibold text-themed">Members</h2>
          <span className="ml-auto text-xs text-themed-dim tabular-nums">
            {roster.length}
          </span>
        </div>

        {roster.length === 0 ? (
          <div className="p-12 text-center">
            <Users className="w-12 h-12 mx-auto mb-4 text-themed-dim" />
            <p className="text-themed-muted">
              No members yet. You&rsquo;re early.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-themed p-2 space-y-1">
            {roster.map((entry) => (
              <RosterRow key={entry.creatorId} entry={entry} />
            ))}
          </div>
        )}
      </GlassCard>
      )}
    </div>
  );
}
