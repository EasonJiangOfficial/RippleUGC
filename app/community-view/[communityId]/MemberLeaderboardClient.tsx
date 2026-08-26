"use client";

/**
 * CREATOR-FACING community view (client).
 *
 * Renders, for a member: their OWN rank + stats card, the community-WIDE
 * money-free dashboard (hero KPIs · trends · platform mix), and the community
 * LEADERBOARD.
 *
 * ONE LOOK ACROSS BOTH SIDES (owner, 2026-08-08, on a screenshot: "why does
 * the student view of the community dashboard leaderboard thing look different
 * than the team member view"). It looked different because it WAS different.
 * The rank marker is now the SHARED `components/leaderboard/shared` RankBadge —
 * this file used to fork it into emoji medals — and platform names go through
 * the SHARED community label map rather than being printed as the raw Prisma
 * enum ("INSTAGRAM · TIKTOK · YOUTUBE" on a customer's screen).
 *
 * PEER VISIBILITY — TWO OWNER INSTRUCTIONS, both 2026-08-08. The full reasoning
 * is on `MemberLeaderboardEntry` in lib/community/member-view/types.ts.
 *
 *  (1) "on student view can you remove them being able to see the other members
 *      analytics?" — the expandable peer rows (video grid + avg views, cadence,
 *      engagement, followers, platforms) went away, withheld at the SERVER.
 *  (2) "on the brand and communtiy side creator view into the community or
 *      brand there shouldnt just be a member list it should be the
 *      leaderboard", because a creator on a brand campaign ALREADY sees a full
 *      peer board (components/campaigns/CampaignCreatorLeaderboard.tsx). So the
 *      ranking and its two headline metrics came back.
 *
 * The line that held through BOTH is MONEY: no earnings for any peer, ever, and
 * the payload has no field to carry them. Performance is shared; money is not.
 * What is still withheld from peers — cadence, followers, platforms, avg views,
 * engagement and the per-peer video drill-down — is withheld at the SERVER, not
 * hidden here, because a client-side hide was never privacy: the bytes would
 * still be in the response. The member's own full numbers survive on
 * `viewerStats`.
 *
 * The board renders through the SHARED `RankedCreatorRows`, the same component
 * the leader dashboards use, so this view and the team view cannot diverge
 * again. That is the fork the parity guard existed to close, closed at the
 * component level rather than just the rank chip.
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
// The SHARED rank marker — the same component the team/staff leaderboard rows
// render. This view used to keep a private fork that painted emoji medals; see
// the docblock on RankBadge for why one concept now has one implementation.
import { RankBadge } from "@/components/leaderboard/shared";
// The SHARED ranked-row list — the SAME component the brand/community LEADER
// dashboards render. The creator-facing board is no longer a fork of it: the
// owner asked why the student view looked different from the team view, and
// "because it is a different component" stopped being an acceptable answer.
import { RankedCreatorRows } from "@/components/leaderboard/RankedCreatorRows";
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
  MemberVideo,
  MemberViewResponse,
} from "@/lib/community/member-view/types";
import type { DashboardWindow } from "@/lib/community/dashboard-types";
// The SHARED block list — the SAME module the settings card and the server
// filter import, so a key can never exist in one place but not the other
// (lib/org/member-blocks.ts). Client-safe: pure data + pure functions.
import { ANALYTICS_MASTER_BLOCK_KEYS } from "@/lib/org/member-blocks";
import { MemberHeroKpiRow } from "./charts/MemberHeroKpiRow";
import { StatTile, statTileGridClass } from "@/components/org/StatTile";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { formatViewCount, formatCompactCount } from "@/lib/format-views";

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
  if (n < 1_000) return Math.round(n).toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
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
  return (
    <UserAvatar
      image={image}
      name={name}
      alt={name ?? "Member"}
      className={`${AVATAR_SIZE[size]} shrink-0 rounded-full`}
    />
  );
}

/**
 * The defensive empty-community fallback for the hero band, for when the
 * money-free dashboard bundle carries no `hero` block. It shows the SAME three
 * metrics as `MemberHeroKpiRow`, so it renders the SAME shared `StatTile` — it
 * used to be a local hand-rolled `StatCard` (a flat `surface-secondary` row
 * with a 20px number and per-metric Tailwind text colours), which meant this
 * one page shipped two different "Members" cards depending on which branch it
 * took. It differs from `MemberHeroKpiRow` in exactly one way, deliberately:
 * no delta, because this path has no windowed data to compute one from.
 */
function FallbackHeroRow({
  hiddenBlocks,
  totalMembers,
  totalVideos,
  totalViews,
}: {
  hiddenBlocks: ReadonlySet<string>;
  totalMembers: number;
  totalVideos: number;
  totalViews: number;
}) {
  const tiles = [
    {
      key: "heroMembers",
      label: "Members",
      value: fmtNum(totalMembers),
      icon: Users,
      meaning: "people" as const,
      caption: "current roster",
    },
    {
      key: "heroVideos",
      label: "Videos",
      value: fmtNum(totalVideos),
      icon: Video,
      meaning: "content" as const,
      caption: "all time",
    },
    {
      key: "heroViews",
      label: "Views",
      value: fmtNum(totalViews),
      icon: Eye,
      meaning: "performance" as const,
      caption: "all time",
    },
  ].filter((t) => !hiddenBlocks.has(t.key));

  if (tiles.length === 0) return null;

  return (
    <div className={statTileGridClass(tiles.length)}>
      {tiles.map((t, i) => (
        <StatTile
          key={t.key}
          cardKey={t.key}
          index={i}
          label={t.label}
          value={t.value}
          icon={t.icon}
          meaning={t.meaning}
          caption={t.caption}
        />
      ))}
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
        {/* Same defect as the platforms line above, same fix: the community
            LEADER's identical chip (charts/ContentSection) already renders
            `PLATFORM_LABELS[video.platform]`, this one printed the raw enum.
            The chip stays micro-caps (a small, quiet, non-interactive label),
            but the STRING is now the human label, so a platform whose label
            differs from its enum renders correctly instead of leaking the
            column value. */}
        <span className="absolute left-1.5 top-1.5 bg-[var(--loud)] px-1.5 py-0.5 font-mono text-micro uppercase text-[var(--loud-text)]">
          {platformLabel(video.platform)}
        </span>
      </div>
      <div className="p-2 flex items-center justify-between gap-2 text-xs">
        <span className="flex items-center gap-1 text-themed font-semibold tabular-nums">
          <Eye className="w-3 h-3 text-themed-dim" />
          {formatViewCount(video.views)}
        </span>
        <span className="flex items-center gap-1 text-themed-muted">
          <Heart className="h-3 w-3 text-themed-dim" />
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
 * PEER leaderboard rows. Peers arrive as the narrow `MemberLeaderboardEntry`
 * (rank · identity · totalViews · videoCount), so there is nothing about
 * another member to expand into — cadence, followers, platforms, avg views,
 * engagement and their videos are all withheld at the SERVER. This card is fed
 * by `viewerStats`, which the server fills from the viewer's OWN row only, and
 * it is the only place those deeper numbers ever render.
 */
function ViewerStatsCard({ row }: { row: MemberLeaderboardRow }) {
  // De-duped because two raw values can share one label (and a payload may
  // repeat a platform); `platformLabel` falls back to the raw value so a NEW,
  // unmapped platform reads oddly rather than disappearing from the list.
  const platformNames = Array.from(new Set(row.platforms.map(platformLabel)));
  return (
    <div className="overflow-hidden border border-[var(--hairline)] bg-[var(--surface)]">
      <div className="flex items-center gap-2 border-b border-[var(--border-strong)] px-5 py-3">
        <Trophy className="h-4 w-4 text-[var(--color-warning)]" />
        <h2 className="font-mono text-micro uppercase text-themed-muted">
          Your stats
        </h2>
      </div>

      <div className="space-y-4 p-4">
        <div className="flex items-center gap-3">
          <RankBadge rank={row.rank} />
          <Avatar name={row.name} src={row.image} size={40} />
          <div className="min-w-0 flex-1">
            {/* No "You" badge here — the card is titled "Your stats" and the
                badge lives on the viewer's ROSTER entry, so exactly one renders. */}
            <p className="truncate text-body-sm font-medium text-themed">
              {row.name ?? "You"}
            </p>
            <div className="mt-0.5 flex items-center gap-3 text-xs text-themed-dim">
              <span className="flex items-center gap-1">
                <Video className="h-3 w-3" />
                <span className="font-mono tabular-nums">{row.videoCount}</span>{" "}
                videos
              </span>
              {platformNames.length > 0 && (
                // HUMAN labels, not the raw Prisma enum. This line used to be
                // `row.platforms.join(" · ")`, which printed
                // "INSTAGRAM · TIKTOK · YOUTUBE" — a database value, shouted,
                // on a customer's screen, while every other community surface
                // rendered "Instagram · TikTok · YouTube" through the shared
                // map. Dropped `font-mono` with it: a platform NAME is prose in
                // the UI voice, not a datum in the mono data voice.
                <span className="truncate">{platformNames.join(" · ")}</span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 font-mono text-body-sm font-medium tabular-nums text-themed">
            <Eye className="h-3.5 w-3.5 text-themed-dim" />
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
          <p className="text-body-sm italic text-themed-dim">No videos synced yet.</p>
        ) : (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
            {row.videos.slice(0, 12).map((video) => (
              <VideoCard key={video.id} video={video} />
            ))}
          </div>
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

  // The views-ranked peer leaderboard, exactly as the server ordered it. `?? []`
  // tolerates a payload without the key (an older/cached response that still
  // carried the interim `roster` shape renders as an empty board rather than
  // throwing — it is never read as peer metrics).
  const leaderboard = useMemo(() => data?.leaderboard ?? [], [data]);
  const viewerStats = data?.viewerStats ?? null;
  // WHICH BLOCKS THE MANAGER SWITCHED OFF (owner, 2026-08-08). Read straight
  // from the payload — the server already resolved the coarse master and the
  // per-block list into one set (lib/org/member-blocks.ts) and, more
  // importantly, already WITHHELD the data. This set only decides whether to
  // render a heading/empty-state, so a hidden block reads as "gone", not as
  // "empty". A cached/older payload with the coarse flag but no `hiddenBlocks`
  // key is folded in through the SAME shared constant, so the two can't drift.
  const hiddenBlocks = useMemo(() => {
    const set = new Set<string>(data?.hiddenBlocks ?? []);
    if (data?.communityAnalyticsHidden === true) {
      for (const key of ANALYTICS_MASTER_BLOCK_KEYS) set.add(key);
    }
    return set;
  }, [data]);
  // Who to highlight as "You". Comes from the server's own `isViewer` flag
  // (exactly one entry carries it) — never from a client-side identity guess.
  const viewerCreatorId = useMemo(
    () => leaderboard.find((e) => e.isViewer)?.creatorId ?? null,
    [leaderboard],
  );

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
  // True when EVERY community-wide analytics block is off — the coarse master,
  // or the same thing reached one per-block toggle at a time. It only changes
  // the page EYEBROW ("Your standing" instead of "Community analytics"), so it
  // has to mean "there is no community-wide analytics left on this page",
  // which is a question about the resolved block set, not about one column.
  // Each block's own visibility is decided by `hiddenBlocks` at its render
  // site. Server-enforced throughout — this is the matching UI, not the
  // security boundary.
  const analyticsHidden = [...ANALYTICS_MASTER_BLOCK_KEYS].every((key) =>
    hiddenBlocks.has(key),
  );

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
          PageHeader carries title/description/icon/actions only, and an
          eyebrow is the page's own business (see its docblock). */}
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
              {/* Copy follows the payload: a member sees their OWN standing and
                  the community-wide picture, never another member's numbers. */}
              Your standing and this community&rsquo;s overall reach.
              {!hiddenBlocks.has("standing") && data.viewerRank != null && (
                <span data-dashboard-card="standing">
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
                </span>
              )}
            </>
          }
        />
      </div>

      {/* Hero KPI row (Members · Videos · Views — NO earnings). Rich variant when
          the money-free dashboard bundle carries the hero band; falls back to
          the simple stat cards on the defensive empty-community path. Entirely
          HIDDEN when the manager switched the "hero" block off (these ARE
          community-wide totals — only the member's own rank above stays); the
          server then sends neither `dashboard.hero` NOR non-zero totals. */}
      {!hiddenBlocks.has("hero") &&
        (dashboard?.hero ? (
          <MemberHeroKpiRow hero={dashboard.hero} hiddenCards={hiddenBlocks} />
        ) : (
          <FallbackHeroRow
            hiddenBlocks={hiddenBlocks}
            totalMembers={data.totalMembers}
            totalVideos={data.totalVideos}
            totalViews={data.totalViews}
          />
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

      {/* The money-free, peer-free dashboard bands (Trends · Platform mix) —
          lazy recharts bundle. The 30d/90d toggle lives on the Trends heading
          inside this module (it scopes the trend series only). NO Campaigns
          band and NO earnings anywhere; NO Creators band and NO top-videos grid
          either (both rank/name PEERS — the server no longer builds them). */}
      {dashboard && (dashboard.trends || dashboard.content) && (
        <MemberDashboardCharts
          trends={dashboard.trends}
          content={dashboard.content}
          hiddenCards={data.hiddenBlocks}
          // Drive the toggle from the LOADED window (not the requested `window`
          // state) so a failed 30d/90d refetch can't highlight the new range
          // while the charts/subtitles still show the old series — they stay in
          // sync because both come from the loaded bundle. `dashboard.window`
          // is the bundle-level copy, always present even when the manager hid
          // the trends band (in which case the toggle isn't rendered anyway).
          window={dashboard.trends?.window ?? dashboard.window}
          onWindowChange={handleWindowChange}
          isRefreshing={isLoading}
        />
      )}

      {/* The viewer's OWN stats. "ownStats" block off (directly, or via the
          coarse analytics master) → the server sends viewerStats:null and only
          the "#N of M" line above survives. */}
      {!hiddenBlocks.has("ownStats") && viewerStats && (
        <div data-dashboard-card="ownStats">
        <ViewerStatsCard row={viewerStats} />
        </div>
      )}

      {/* LEADERBOARD — views-ranked, the viewer's own row highlighted.
          Owner, 2026-08-08: "on the brand and communtiy side creator view into
          the community or brand there shouldnt just be a member list it should
          be the leaderboard", after pointing out that a creator on a brand
          campaign already sees exactly such a board. It renders through the
          SHARED `RankedCreatorRows` — the same component the leader dashboards
          use — so the creator-facing board and the team board cannot drift
          apart again. Money-free: the payload has no earnings field for anyone,
          so the shared component's optional earnings line never appears.
          Still hidden entirely when the manager switched the "leaderboard" block
          off — directly, or through the coarse analytics master. The server
          sends leaderboard:[] then, so no peer name/rank/view count exists in
          the payload to reveal; this condition only stops the "No members yet"
          empty state from claiming the community is empty when it isn't. */}
      {!hiddenBlocks.has("leaderboard") && (
        <div
          data-dashboard-card="leaderboard"
          className="overflow-hidden border border-[var(--hairline)] bg-[var(--surface)]"
        >
          <div className="flex items-center gap-2 border-b border-[var(--border-strong)] px-5 py-3">
            <Trophy className="h-4 w-4 text-[var(--color-primary)]" />
            <h2 className="font-mono text-micro uppercase text-themed-muted">
              Leaderboard
            </h2>
            <span className="ml-auto font-mono text-mono-data tabular-nums text-themed-dim">
              {leaderboard.length}
            </span>
          </div>

          {leaderboard.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No members yet"
              description="You're early. As soon as anyone else joins this community, they show up here."
            />
          ) : (
            <div className="p-2">
              {/* Already views-ranked by the server — `RankedCreatorRows` takes
                  its entries pre-sorted and derives rank positionally, so the
                  order here IS the server's ranking. No onSelect: a member has
                  no peer detail page to open (that is a leader surface), and no
                  onViewAs: impersonation is leader-only. */}
              <RankedCreatorRows
                entries={leaderboard}
                metric="views"
                viewerCreatorId={viewerCreatorId ?? undefined}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
