"use client";

import { use, useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  Eye,
  Video,
  DollarSign,
  Share2,
  Instagram,
} from "lucide-react";
import {
  TikTokIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { getPlatformProfileUrl, formatHandle } from "@/lib/platform-display";
import { CreatorCadenceSection } from "@/components/charts/CreatorCadenceSection";
import { CreatorDetailChartBand } from "@/components/charts/CreatorDetailChartBand";
import {
  BrandTopVideos,
  EMPTY_TOP_VIDEOS,
} from "@/app/brand/dashboard/BrandTopVideosSection";
import type { FetchTopVideos } from "@/app/brand/dashboard/BrandTopVideosSection";
import { LatestPostsSection } from "@/app/brand/dashboard/LatestPostsSection";
import type { FetchLatestPosts } from "@/app/brand/dashboard/LatestPostsSection";
import type {
  DashboardCampaignOption,
  LatestPostsPage,
  TopVideosPage,
} from "@/lib/community/dashboard-types";
import { BrandMatchingLibrary } from "@/components/brand/BrandVideoMatchingSection";
import { CreatorPayoutInfoCard } from "@/components/brand/CreatorPayoutInfoCard";
import { CreatorPaymentCustomizeCard } from "@/components/brand/CreatorPaymentCustomizeCard";
import { CreatorMemberOpsCard } from "@/components/community/CreatorMemberOpsCard";
import { ViewProfileButton } from "@/components/marketplace/ViewProfileButton";
import { useToast } from "@/lib/toast-context";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { ProgressLogTimeline } from "@/components/org/ProgressLogTimeline";
import { CreatorRemindersCard } from "@/components/org/CreatorRemindersCard";

interface CreatorDetail {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  username: string | null;
  joinedAt: string;
  totalViews: number;
  videoCount: number;
  totalPaid: number;
  platforms: string[];
  connectedAccountCount: number;
  publicProfileUrl: string | null;
  /** Connected social accounts (platform + handle) for clickable profile links.
   *  `profileUrl` is server-resolved (YouTube channel id / TikTok permalink
   *  handle) since the bare username 404s for YT/TikTok. */
  accounts?: { platform: string; username: string; profileUrl?: string | null }[];
}

interface ViewsOverTimeEntry {
  date: string;
  views: number;
}
interface EarningsEntry {
  month: string;
  earnings: number;
}
interface PostFrequencyEntry {
  date: string;
  posts: number;
}
interface CreatorResponse {
  creator: CreatorDetail;
  viewsOverTime: ViewsOverTimeEntry[];
  viewsPerPlatform: {
    instagram: number;
    tiktok: number;
    youtube?: number;
    facebook?: number;
  };
  earningsPerMonth: EarningsEntry[];
  postFrequency: PostFrequencyEntry[];
  /** Baked all-time top videos (legacy seed; interactive card refetches). */
  topVideos: unknown[];
  campaignOptions?: DashboardCampaignOption[];
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString();
}

function initials(name: string | null, email: string): string {
  const src = name?.trim() ? name : email;
  return src
    .split(/[\s@.]+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

/**
 * Exhaustive platform glyph — every Platform enum value renders its brand
 * icon. The old inline IG/TikTok-only checks left a creator's connected
 * YouTube (and Facebook) accounts invisible on this page. Each glyph carries
 * an aria-label with the platform name so screen readers (and tests) can see
 * which accounts are connected.
 */
function PlatformGlyph({
  platform,
  className = "h-4 w-4",
}: {
  platform: string;
  className?: string;
}) {
  if (platform === "INSTAGRAM") {
    return (
      <span role="img" aria-label="Instagram" className="inline-flex">
        <Instagram className={`${className} text-[var(--color-instagram)]`} />
      </span>
    );
  }
  if (platform === "TIKTOK") {
    return (
      <span role="img" aria-label="TikTok" className="inline-flex">
        <TikTokIcon className={`${className} text-themed`} />
      </span>
    );
  }
  if (platform === "YOUTUBE") {
    return (
      <span role="img" aria-label="YouTube" className="inline-flex">
        <YouTubeIcon className={className} />
      </span>
    );
  }
  if (platform === "FACEBOOK") {
    return (
      <span role="img" aria-label="Facebook" className="inline-flex">
        <FacebookIcon className={`${className} text-[#1877F2]`} />
      </span>
    );
  }
  return null;
}

export default function BrandCreatorDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: creatorId } = use(params);
  const router = useRouter();
  const toast = useToast();
  const { readOnly } = useImpersonation();
  const [data, setData] = useState<CreatorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  // Bumped after every match/unmatch in the inline matching library AND every
  // Mark Irrelevant / Undo / pay override (library cards or the ledger table —
  // both live in the combined Videos card) — remounts the keyed cadence
  // section, silently refreshes the ledger AND the library (via their
  // refreshToken props, preserving optimistic state), and silently refetches
  // the page's own GET (hero totals + charts) below, which excludes flagged
  // posts server-side.
  const [matchVersion, setMatchVersion] = useState(0);

  // `silent` skips the loading flip so a refetch never collapses the mounted
  // page into the full-page spinner (that would unmount the matching panel /
  // breakdown mid-session). Stale data stays visible until the fresh payload
  // lands.
  const loadDetail = useCallback(
    async ({ silent = false }: { silent?: boolean } = {}) => {
      if (!silent) setLoading(true);
      try {
        const res = await fetch(`/api/brand/creators/${creatorId}`);
        if (!res.ok) throw new Error("load-failed");
        const body: CreatorResponse = await res.json();
        setData(body);
      } catch {
        toast.error("Failed to load creator");
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [creatorId, toast],
  );

  // Top Videos + Latest Posts fetchers — SHARED BrandTopVideos /
  // LatestPostsSection (dashboard unification) pointed at this ONE creator.
  const fetchTopVideos = useCallback<FetchTopVideos>(async (args) => {
    const searchParams = new URLSearchParams({
      range: args.range,
      offset: String(args.offset),
      sort: args.sort,
    });
    if (args.range === "custom") {
      if (args.start) searchParams.set("start", args.start);
      if (args.end) searchParams.set("end", args.end);
    }
    if (args.campaignId) searchParams.set("campaignId", args.campaignId);
    const res = await fetch(
      `/api/brand/creators/${creatorId}/top-videos?${searchParams.toString()}`,
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: "Request failed" }));
      throw new Error(body.error ?? `HTTP ${res.status}`);
    }
    return (await res.json()) as TopVideosPage;
  }, [creatorId]);

  const fetchLatestPosts = useCallback<FetchLatestPosts>(
    async ({ offset, limit, campaignId }) => {
      const searchParams = new URLSearchParams({
        offset: String(offset),
        limit: String(limit),
      });
      if (campaignId) searchParams.set("campaignId", campaignId);
      const res = await fetch(
        `/api/brand/creators/${creatorId}/latest-posts?${searchParams.toString()}`,
      );
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      return (await res.json()) as LatestPostsPage;
    },
    [creatorId],
  );

  // Thumbnail self-heal (B4) — the brand-lens second rung, keyed by the
  // PlatformPost ROW id. Same endpoint the brand dashboard's Top Videos /
  // Latest Posts rows already use.
  const thumbnailHealUrl = useCallback(
    (postId: string) => `/api/brand/posts/${encodeURIComponent(postId)}/thumbnail`,
    [],
  );

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  // Match / irrelevant changes alter the page-level payload server-side
  // (hero totals, views/earnings charts, top videos all exclude
  // marked-irrelevant posts) — refetch it on every bump, silently.
  useEffect(() => {
    if (matchVersion === 0) return;
    loadDetail({ silent: true });
  }, [matchVersion, loadDetail]);

  if (loading || !data) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner size="lg" />
      </div>
    );
  }

  const { creator } = data;

  // Stat strip. Per-SURFACE accent differences are sanctioned (owner, quoted in
  // __tests__/components/DashboardWidgetParity.component.test.tsx: "The only
  // difference should be the colors"), but this strip had no per-surface accent
  // — it had a different arbitrary hue per STAT (views cyan, videos violet)
  // that the community twin renders blue, and that this page's OWN onboarding
  // mock (app/onboarding/brand/page.tsx) also renders blue. So the semantic is:
  // count/metric stats take the blue metric hue on BOTH sides; only the
  // money stat keeps its own (emerald) hue, because money means something.
  const stats = [
    { label: "Total Views", value: formatNumber(creator.totalViews), icon: Eye, color: "text-[var(--color-primary)]" },
    { label: "Total Videos", value: formatNumber(creator.videoCount), icon: Video, color: "text-[var(--color-primary)]" },
    { label: "Total Paid", value: formatMoney(creator.totalPaid), icon: DollarSign, color: "text-[var(--color-success)]" },
    { label: "Platforms", value: String(creator.platforms.length), icon: Share2, color: "text-[var(--color-primary)]" },
  ];

  return (
    <div className="space-y-6">
      {/* Back button */}
      <button
        type="button"
        onClick={() => router.push("/brand/creators")}
        className="flex items-center gap-2 text-sm text-themed-muted hover:text-themed transition-colors"
      >
        <ArrowLeft size={16} />
        Back to Creators
      </button>

      {/* Creator header */}
      <GlassCard>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            {creator.image ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={creator.image}
                alt=""
                className="h-16 w-16 rounded-full object-cover border border-themed"
              />
            ) : (
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] border border-themed text-lg font-bold text-themed">
                {initials(creator.name, creator.email)}
              </div>
            )}
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-themed">
                {creator.name ?? creator.email}
              </h1>
              <p className="mt-1 text-sm text-themed-muted">
                {creator.username
                  ? `${formatHandle(creator.username)}`
                  : creator.email}
                <span className="mx-2 text-themed-dim">•</span>
                Joined {formatDate(creator.joinedAt)}
              </p>
            </div>
          </div>

          {/* Connected accounts block — one glyph per connected platform.
              Rendered from the payload's platforms array (exhaustive), so a
              YouTube or Facebook account shows up exactly like IG/TikTok.
              Laid out exactly like the community twin: the public-profile link
              sits beside the glyph row. */}
          <div className="flex items-center gap-3">
            {/* Public marketplace profile link (when listed). */}
            <ViewProfileButton href={creator.publicProfileUrl} />
            <div className="flex items-center gap-2">
              {creator.platforms.map((p) => (
                <PlatformGlyph key={p} platform={p} className="h-5 w-5" />
              ))}
            </div>
          </div>
        </div>

        {/* Clickable account handles — open each connected social profile in a
            new tab. Glyphs alone showed WHICH platforms were connected but not
            the handles/links the brand can actually visit. */}
        {creator.accounts && creator.accounts.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {creator.accounts.map((a) => {
              // Server-resolved URL (YouTube channel id / TikTok handle);
              // fall back to the username-based builder for legacy payloads.
              const href =
                a.profileUrl ?? getPlatformProfileUrl(a.platform, a.username);
              const key = `${a.platform}:${a.username}`;
              const cls =
                "inline-flex items-center gap-1.5 rounded-full surface-secondary px-2.5 py-1 text-xs font-medium text-themed";
              const body = (
                <>
                  <PlatformGlyph platform={a.platform} className="h-3.5 w-3.5" />
                  <span className="truncate">{formatHandle(a.username)}</span>
                </>
              );
              return href ? (
                <a
                  key={key}
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`${cls} transition hover:underline hover:opacity-80`}
                  aria-label={`Open ${formatHandle(a.username)} on ${a.platform}`}
                >
                  {body}
                </a>
              ) : (
                <span key={key} className={cls}>
                  {body}
                </span>
              );
            })}
          </div>
        )}
      </GlassCard>

      {/* Compact Stat Strip.
          SECTION ORDER IS SHARED WITH THE COMMUNITY TWIN
          (app/community/creators/[id]/page.tsx): header → stat strip →
          member-ops → progress log → this side's EXCLUSIVE cards → chart band
          → top videos/latest posts. The strip used to sit way down the page
          here (below the Videos library) while community put it directly under
          the header, so the same two pages read in a different order. */}
      <div className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-[var(--glass-border)]">
          {stats.map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg font-semibold text-themed tabular-nums">
                    {stat.value}
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Roadmap / to-dos / weekly goals / notes — one tabbed card, the SAME
          one the community twin mounts. This page used to render only the bare
          CreatorWeeklyGoalEditor (one of the four tabs) with no `embedded`
          prop, so a brand leader got a stray standalone "Weekly goals" header
          and had no access to roadmap progress, per-member to-dos or notes at
          all — even though /brand/roadmap already lets them BUILD a roadmap.
          Each tab reads this org's own route family under requireBrandSession.
          `readOnly` comes from the same View-as hook the progress log below
          already uses: under impersonation the middleware 403s every mutation
          these panes fire, so their controls must not render at all. */}
      <CreatorMemberOpsCard
        memberId={creatorId}
        apiPrefix="/api/brand/creators"
        orgLabel="brand"
        readOnly={readOnly}
      />

      {/* Daily progress log — the creator's own dated check-ins, plus any
          leader notes added alongside them. */}
      <ProgressLogTimeline orgKind="brand" creatorId={creatorId} readOnly={readOnly} />

      {/* Manager-private reminders about this creator, on a date of the
          manager's choosing — they surface on the dashboard on the day. The
          SAME card the community twin mounts. Nothing here is ever shown or
          sent to the creator. */}
      <CreatorRemindersCard orgKind="brand" creatorId={creatorId} readOnly={readOnly} />

      {/* ── BRAND-EXCLUSIVE cards ────────────────────────────────────────────
          Money (payout info, payment customise) and the matching library stay
          brand-only, and sit in the SAME slot the community twin gives its own
          exclusive card (Brands & Campaigns): after the progress log, before
          the chart band. */}

      {/* Payout Info */}
      <CreatorPayoutInfoCard creatorId={creatorId} />

      {/* Customize payment — per-creator override of the campaign deal
          (base pay / CPM / view bonuses, each independently inheritable). */}
      <CreatorPaymentCustomizeCard creatorId={creatorId} />

      {/* Daily Discord digest — relocated to the Alerts page's per-creator
          list (owner decision 2026-07-16); CreatorDigestToggleCard removed. */}

      {/* Videos — the matching library IS the whole surface (owner: "the
          matching library should just be that"; the old per-video ledger
          card is gone). The library carries the canonical payout chips,
          click-to-edit pay pills, Mark Irrelevant, self-healing thumbnails
          and post click-throughs. refreshToken (NOT a remount key — a
          remount would wipe optimistic state) silently refetches it when
          anything else bumps matchVersion, and its own onChanged bumps the
          SAME matchVersion so the hero totals, charts and cadence refetch
          too — the irrelevant flag drops the post from every brand
          statistic, not just this card. */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Video className="h-5 w-5 text-[var(--color-success)] shrink-0" />
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-themed">Videos</h2>
            <p className="text-xs text-themed-dim">
              Every video on {creator.name ?? "this creator"}&apos;s connected
              accounts: match cross-platform copies, set custom pay, and mark
              videos irrelevant. A matched group counts once, on its best
              platform. Click a thumbnail to open the post.
            </p>
          </div>
        </div>
        <BrandMatchingLibrary
          creatorId={creatorId}
          refreshToken={matchVersion}
          onChanged={() => setMatchVersion((v) => v + 1)}
        />
      </GlassCard>

      {/* Compact chart band — shared ChartCard/Donut primitives (dashboard kit)
          instead of three stacked full-width GlassCard charts. */}
      <CreatorDetailChartBand
        variant="brand"
        viewsOverTime={data.viewsOverTime}
        viewsPerPlatform={data.viewsPerPlatform}
        earningsPerMonth={data.earningsPerMonth}
      />

      {/* Top Videos + Latest Posts — side by side >=lg (owner 2026-07-28:
          same SHARED BrandTopVideos + LatestPostsSection the creator /
          community dashboards use, with campaign filter). */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <BrandTopVideos
          key={`tv-${creatorId}-${matchVersion}`}
          initialVideos={EMPTY_TOP_VIDEOS}
          fetchTopVideos={fetchTopVideos}
          scopeLabel={`from ${creator.name ?? "this creator"}`}
          thumbnailHealUrl={thumbnailHealUrl}
          campaignOptions={data.campaignOptions ?? []}
        />
        <LatestPostsSection
          key={`lp-${creatorId}-${matchVersion}`}
          fetchLatestPosts={fetchLatestPosts}
          subtitle={`Newest posts from ${creator.name ?? "this creator"} · cross-platform copies listed separately`}
          thumbnailHealUrl={thumbnailHealUrl}
          campaignOptions={data.campaignOptions ?? []}
        />
      </div>

      {/* Posting cadence — calendar heatmap ↔ bars toggle, week/month rollups,
          and a date-filtered video list. Self-contained (fetches its own
          per-creator cadence data, scoped to this brand). Supersedes the old
          standalone Post-Frequency bar card; the bars live behind the toggle.
          Keyed on matchVersion — the video list dedups by UnifiedVideo group. */}
      <CreatorCadenceSection key={`cadence-${matchVersion}`} creatorId={creatorId} />

    </div>
  );
}

// CreatorPayoutInfoBrandView moved to components/brand/CreatorPayoutInfoCard
// (file-size cap) — same redacted brand-side payout view.
